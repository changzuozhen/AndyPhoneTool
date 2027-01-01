Pod::Spec.new do |s|
  s.name           = 'ImageQualityAnalyzer'
  s.version        = '1.0.0'
  s.summary        = 'On-device image sharpness, exposure histogram, and iOS 18 aesthetics analyzer'
  s.description    = 'Accelerate/vImage Laplacian variance sharpness, exposure clipping histogram, and Vision CalculateImageAestheticsScoresRequest (iOS 18+).'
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

  s.frameworks = 'Foundation', 'Accelerate', 'Vision', 'Photos', 'ImageIO', 'CoreGraphics', 'CoreML', 'CryptoKit', 'UIKit'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
