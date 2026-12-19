# Store-lane guards (Q26/Q27 moved here from the Fastfile; Q407 adds the Node and
# settings checks). Uses only user_error! and message from fastlane's UI plus
# plain Ruby, so fastlane/test/guards_test.rb can load it without fastlane.
# Must run under Ruby 2.6 (the macOS system Ruby): no endless method defs.
# Q412: everything lives in module SbtGuards (module_function), so no helper is a
# top-level method that could clash with fastlane or a plugin. The Fastfile calls
# SbtGuards.<name>(...); calls between the helpers stay bare.

module SbtGuards
  module_function

  # Q407b: this file is loaded at the top level, where fastlane has no bare UI
  # (only Fastlane::UI, which the Fastfile sees because fastlane evaluates it
  # inside Fastlane::FastFile). Every call goes through this helper: fastlane's
  # UI first, then a top-level UI (the tests' stand-in). Never defines a UI.
  def guard_ui
    return Fastlane::UI if defined?(Fastlane::UI)
    return FastlaneCore::UI if defined?(FastlaneCore::UI)
    return ::UI if defined?(::UI)
    raise "fastlane/guards.rb: fastlane's UI was not found (load it from the Fastfile)."
  end

  # --- Staging guard (Q26/Q27) -------------------------------------------------
  # VITE_API_BASE_URL is baked into the web bundle at build time. A store build
  # made while pointed at staging would send real users to staging, so both
  # lanes refuse to ship one: an env check, plus a scan of the synced bundle.
  STAGING_PATTERN = /school-bus-tracker-staging|\.up\.railway\.app/

  # Repo root, whatever directory fastlane happens to run from.
  def repo_root
    candidates = []
    candidates << File.expand_path("..", __dir__) if __dir__
    candidates << File.expand_path("..") << Dir.pwd
    root = candidates.find { |d| File.exist?(File.join(d, "capacitor.config.ts")) }
    guard_ui.user_error!("Could not find the repo root (no capacitor.config.ts near #{Dir.pwd}).") unless root
    root
  end

  def staging_fix_hint(platform)
    "Fix: `unset VITE_API_BASE_URL` (and make sure it isn't in a local .env), then " \
    "`npm run build && npx cap sync #{platform}` from the repo root, then re-run this lane."
  end

  def ensure_no_staging_env!(platform)
    if ENV["VITE_API_BASE_URL"].to_s.strip != ""
      guard_ui.user_error!(
        "VITE_API_BASE_URL is set (#{ENV["VITE_API_BASE_URL"]}). Store builds must use the " \
        "production default. #{staging_fix_hint(platform)}"
      )
    end
  end

  # Fails if the env var is set, the synced bundle is missing/empty, or any file
  # in it mentions a staging/Railway URL. bundle_rel is relative to the repo root.
  # root defaults to repo_root (the tests pass a temp folder, Q407).
  def ensure_not_staging!(bundle_rel, platform, root = repo_root)
    ensure_no_staging_env!(platform)

    bundle_dir = File.join(root, bundle_rel)
    files = Dir.glob(File.join(bundle_dir, "**", "*")).select { |f| File.file?(f) }
    if files.empty?
      guard_ui.user_error!(
        "No web bundle at #{bundle_rel}. Run `npm run build && npx cap sync #{platform}` first."
      )
    end

    hits = files.select { |f| File.binread(f).match?(STAGING_PATTERN) }
    unless hits.empty?
      shown = hits.first(5).map { |f| f.sub("#{root}/", "") }.join(", ")
      guard_ui.user_error!(
        "The synced bundle points at staging (#{shown}). #{staging_fix_hint(platform)}"
      )
    end
    guard_ui.message("Staging guard: #{files.length} bundle files in #{bundle_rel}, no staging URL.")
  end

  # --- Node check (Q407) -------------------------------------------------------
  # The Capacitor CLI (the Android lane's copy step) needs Node 22 or later, but
  # the project pins Node 20, so a plain run fails half way. Check first.

  # "v20.20.2", or nil when Node isn't found.
  def node_version
    out = `node -v 2>/dev/null`
    $?.success? ? out.strip : nil
  rescue SystemCallError
    nil
  end

  def ensure_node_22!(version = node_version)
    major = version.to_s[/\Av?(\d+)(?:\.|\z)/, 1]
    if major.nil?
      guard_ui.user_error!(
        "Node not found: the Capacitor CLI needs Node 22 or later. Install Node 24 " \
        "(nvm install 24), then re-run the Android lane under it (nvm exec 24 before the lane command)."
      )
    elsif major.to_i < 22
      guard_ui.user_error!(
        "Node #{version}: the Capacitor CLI needs Node 22 or later. Re-run the Android lane " \
        "under Node 24 (nvm exec 24 before the lane command)."
      )
    end
    guard_ui.message("Node check: #{version} (22 or later).")
  end

  # --- Store settings (Q407) ---------------------------------------------------
  # Checked before any build work, so a missing setting stops the lane at once.
  # Messages name the settings only, never their values.

  # Settings that must be present and non-blank. Returns name => stripped value.
  def require_env!(names)
    missing = names.select { |n| ENV[n].to_s.strip.empty? }
    unless missing.empty?
      guard_ui.user_error!(
        "Missing store settings: #{missing.join(', ')}. Set them in a plain terminal " \
        "before running this lane (see fastlane/.env.example)."
      )
    end
    names.each_with_object({}) { |n, h| h[n] = ENV[n].to_s.strip }
  end

  # Settings that must point at an existing file (a leading ~/ is expanded).
  # Returns name => expanded path.
  def require_env_files!(names)
    missing = []
    not_files = []
    found = {}
    names.each do |n|
      raw = ENV[n].to_s.strip
      if raw.empty?
        missing << n
        next
      end
      path = File.expand_path(raw)
      if File.file?(path)
        found[n] = path
      else
        not_files << n
      end
    end
    problems = []
    problems << "not set: #{missing.join(', ')}" unless missing.empty?
    problems << "not an existing file: #{not_files.join(', ')}" unless not_files.empty?
    unless problems.empty?
      guard_ui.user_error!(
        "Store settings problem (#{problems.join('; ')}). Set each to the full path of its " \
        "key file in a plain terminal before running this lane (see fastlane/.env.example)."
      )
    end
    found
  end

  def ensure_java_home!
    if ENV["JAVA_HOME"].to_s.strip.empty?
      guard_ui.user_error!("Set JAVA_HOME to your JDK before running the Android lane.")
    end
  end
end
