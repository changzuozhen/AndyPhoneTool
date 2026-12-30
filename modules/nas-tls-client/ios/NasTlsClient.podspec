Pod::Spec.new do |s|
  s.name           = 'NasTlsClient'
  s.version        = '1.0.0'
  s.summary        = 'Native HTTP/HTTPS client with TOFU SHA-256 certificate pinning for NAS'
  s.description    = 'Native URLSession client supporting trust-on-first-use SHA-256 certificate pinning for self-signed Synology NAS HTTPS endpoints.'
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

  s.frameworks = 'Foundation', 'Security'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
