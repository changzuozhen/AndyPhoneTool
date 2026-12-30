Pod::Spec.new do |s|
  s.name           = 'VisionFaceDetector'
  s.version        = '1.0.0'
  s.summary        = 'On-device Vision face landmarks and blink suspicion detector'
  s.description    = 'Apple Vision ANE face detection, normalized top-left coordinates, eye center and EAR blink detection.'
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

  s.frameworks = 'Foundation', 'Vision', 'Photos', 'ImageIO', 'CoreGraphics', 'UIKit'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
