# Q407b: run by guards_test.rb in a SEPARATE Ruby process, so it can load
# guards.rb the way the Fastfile does: fastlane defines only Fastlane::UI, with
# no top-level UI. Prints one word saying which UI raised the check's error.
#   ruby fastlane/test/load_shape.rb fastlane   # only Fastlane::UI
#   ruby fastlane/test/load_shape.rb both       # Fastlane::UI and a top-level UI

module Fastlane
  module UI
    class StandIn < StandardError; end

    def self.user_error!(msg)
      raise StandIn, msg
    end

    def self.message(_msg); end
  end
end

if ARGV[0] == "both"
  module UI
    class TopLevel < StandardError; end

    def self.user_error!(msg)
      raise TopLevel, msg
    end

    def self.message(_msg); end
  end
end

require_relative "../guards"

ENV.delete("Q407B_MADE_UP_SETTING")
begin
  SbtGuards.require_env!(["Q407B_MADE_UP_SETTING"])
  puts "NO_ERROR"
rescue Fastlane::UI::StandIn
  puts "FASTLANE_UI"
rescue NameError => e
  puts "NAME_ERROR #{e.class}"
rescue StandardError => e
  puts "OTHER #{e.class}"
end
