Pod::Spec.new do |s|
  s.name           = 'DeviceTelemetry'
  s.version        = '1.0.0'
  s.summary        = 'Native hardware, memory, thermal, and interface telemetry'
  s.description    = 'Native device hardware, Mach VM, battery, thermal, and interface telemetry for AndyPhoneTool'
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
