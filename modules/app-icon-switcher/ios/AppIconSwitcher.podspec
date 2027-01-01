Pod::Spec.new do |s|
  s.name           = 'AppIconSwitcher'
  s.version        = '1.0.0'
  s.summary        = 'Runtime alternate app icon switcher for iOS and Android'
  s.description    = 'Switches between bundled brand icons and the build-provenance debug icon at runtime for AndyPhoneTool.'
  s.author         = ''
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = {
    :ios => '16.4',
    :tvos => '16.4'
  }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.frameworks = 'Foundation', 'UIKit'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
