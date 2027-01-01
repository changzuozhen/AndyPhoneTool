Pod::Spec.new do |s|
  s.name           = 'LanHandoff'
  s.version        = '1.0.0'
  s.summary        = 'Encrypted one-time LAN TCP handoff and PIN-encrypted offline fallback'
  s.description    = 'Provides L2 framed-TCP AES-256-GCM one-time LAN handoff sessions and L1 PBKDF2-HMAC-SHA256 + AES-256-GCM offline QR payload encryption.'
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

  s.frameworks = 'Foundation', 'Security', 'CryptoKit'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
