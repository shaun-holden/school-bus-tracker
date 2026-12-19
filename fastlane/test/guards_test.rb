# Q407: tests for the store-lane guards in fastlane/guards.rb (the first tests
# for the Q26/Q27 staging guard, Q29). Plain Ruby + minitest, no fastlane, no
# network. Run: ruby fastlane/test/guards_test.rb
# Every value below is made up; temp files live in a throwaway folder.
require "minitest/autorun"
require "tmpdir"
require "fileutils"
require "open3"
require "rbconfig"

# Stand-in for fastlane's UI: user_error! raises, message does nothing.
module UI
  class UserError < StandardError; end

  def self.user_error!(msg)
    raise UserError, msg
  end

  def self.message(_msg); end
end

require_relative "../guards"

class GuardsTest < Minitest::Test
  include SbtGuards # Q412: the helpers live in module SbtGuards

  TOUCHED = %w[ASC_KEY_ID ASC_ISSUER_ID ASC_KEY_FILEPATH PLAY_STORE_JSON_KEY
               VITE_API_BASE_URL JAVA_HOME HOME Q407_A Q407_B Q407_FILE].freeze

  def setup
    @saved = TOUCHED.each_with_object({}) { |k, h| h[k] = ENV[k] }
    @tmp = Dir.mktmpdir("q407-guards")
  end

  def teardown
    @saved.each { |k, v| v.nil? ? ENV.delete(k) : ENV[k] = v }
    FileUtils.remove_entry(@tmp) if @tmp && File.exist?(@tmp)
  end

  def assert_stops(pattern = nil, &blk)
    err = assert_raises(UI::UserError, &blk)
    assert_match(pattern, err.message) if pattern
    err
  end

  # --- Node check ---
  def test_node_20_stops_with_node_22_hint
    err = assert_stops(/Node 22/) { ensure_node_22!("v20.20.2") }
    assert_match(/nvm exec 24/, err.message)
  end

  def test_node_22_and_24_pass
    ensure_node_22!("v22.0.0")
    ensure_node_22!("v24.11.1")
  end

  # Q412: a bare major ("v22", "24") is a version, not "Node not found".
  def test_node_bare_major_passes
    ensure_node_22!("v22")
    ensure_node_22!("24")
  end

  def test_node_bare_major_20_stops_with_node_22_hint
    assert_stops(/Node 22/) { ensure_node_22!("v20") }
  end

  def test_node_garbage_still_not_found
    assert_stops(/Node not found/) { ensure_node_22!("vx") }
  end

  def test_node_not_found_stops
    assert_stops(/Node not found/) { ensure_node_22!(nil) }
    assert_stops(/Node not found/) { ensure_node_22!("") }
  end

  # --- require_env! ---
  def test_require_env_names_missing_and_blank_in_one_error
    ENV.delete("Q407_A")
    ENV["Q407_B"] = "   "
    err = assert_stops { require_env!(%w[Q407_A Q407_B]) }
    assert_includes err.message, "Q407_A"
    assert_includes err.message, "Q407_B"
  end

  def test_require_env_present_returns_values
    ENV["Q407_A"] = " made-up-id-1 "
    ENV["Q407_B"] = "made-up-id-2"
    assert_equal({ "Q407_A" => "made-up-id-1", "Q407_B" => "made-up-id-2" }, require_env!(%w[Q407_A Q407_B]))
  end

  def test_require_env_error_never_shows_a_value
    ENV["Q407_A"] = "MADEUP-VALUE-SHOULD-NOT-PRINT"
    ENV.delete("Q407_B")
    err = assert_stops { require_env!(%w[Q407_A Q407_B]) }
    refute_includes err.message, "MADEUP-VALUE-SHOULD-NOT-PRINT"
  end

  # --- require_env_files! ---
  def test_require_env_files_returns_expanded_path
    file = File.join(@tmp, "made-up-key.txt")
    File.write(file, "not a real key")
    ENV["Q407_FILE"] = file
    assert_equal({ "Q407_FILE" => File.expand_path(file) }, require_env_files!(["Q407_FILE"]))
  end

  def test_require_env_files_expands_a_tilde_path
    home = File.join(@tmp, "home")
    FileUtils.mkdir_p(File.join(home, "keys"))
    File.write(File.join(home, "keys", "made-up.json"), "{}")
    ENV["HOME"] = home
    ENV["Q407_FILE"] = "~/keys/made-up.json"
    got = require_env_files!(["Q407_FILE"])
    assert_equal File.join(File.expand_path(home), "keys", "made-up.json"), got["Q407_FILE"]
  end

  def test_require_env_files_missing_file_names_the_setting_not_the_path
    ENV["Q407_FILE"] = File.join(@tmp, "MADEUP-MISSING-KEY.json")
    err = assert_stops(/Q407_FILE/) { require_env_files!(["Q407_FILE"]) }
    refute_includes err.message, "MADEUP-MISSING-KEY"
  end

  def test_require_env_files_unset_is_named
    ENV.delete("Q407_FILE")
    assert_stops(/Q407_FILE/) { require_env_files!(["Q407_FILE"]) }
  end

  # --- JAVA_HOME ---
  def test_java_home_blank_stops
    ENV["JAVA_HOME"] = " "
    assert_stops(/JAVA_HOME/) { ensure_java_home! }
    ENV["JAVA_HOME"] = File.join(@tmp, "made-up-jdk")
    ensure_java_home!
  end

  # --- web-address guard (Q26/Q27, moved unchanged) ---
  def make_root(bundle_text)
    File.write(File.join(@tmp, "capacitor.config.ts"), "// made-up config\n")
    FileUtils.mkdir_p(File.join(@tmp, "public", "assets"))
    File.write(File.join(@tmp, "public", "assets", "index.js"), bundle_text)
    @tmp
  end

  def test_staging_bundle_stops
    ENV.delete("VITE_API_BASE_URL")
    root = make_root('const api = "https://made-up-app.up.railway.app";')
    assert_stops(/points at staging/) { ensure_not_staging!("public", "ios", root) }
  end

  def test_clean_bundle_passes
    ENV.delete("VITE_API_BASE_URL")
    root = make_root('const api = "https://www.example.test";')
    ensure_not_staging!("public", "ios", root)
  end

  def test_empty_bundle_stops
    ENV.delete("VITE_API_BASE_URL")
    File.write(File.join(@tmp, "capacitor.config.ts"), "")
    assert_stops(/No web bundle/) { ensure_not_staging!("public", "android", @tmp) }
  end

  def test_vite_api_base_url_set_stops
    ENV["VITE_API_BASE_URL"] = "https://made-up.example.test"
    assert_stops(/VITE_API_BASE_URL is set/) { ensure_no_staging_env!("android") }
  end

  # --- Q407b: the real loading shape (separate process, no stand-in UI) ---
  def load_shape(mode)
    out, _status = Open3.capture2e(RbConfig.ruby, File.join(__dir__, "load_shape.rb"), mode)
    out.strip
  end

  def test_loaded_with_only_fastlane_ui_raises_through_fastlane_ui_not_name_error
    assert_equal "FASTLANE_UI", load_shape("fastlane")
  end

  def test_fastlane_ui_wins_over_a_top_level_ui
    assert_equal "FASTLANE_UI", load_shape("both")
  end
end
