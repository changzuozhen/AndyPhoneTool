Pod::Spec.new do |s|
  s.name           = 'PhotoMapStage'
  s.version        = '1.0.0'
  s.summary        = 'Native Apple MapKit photo track & polaroid cluster stage'
  s.description    = 'Dark muted aeronautical MapKit stage with dual-track geodesic polylines, polaroid photo stack markers, hover, and hardware keyboard passthrough for AndyPhoneTool'
  s.author         = ''
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = {
    :ios => '16.4'
  }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.frameworks = 'Foundation', 'UIKit', 'MapKit', 'QuartzCore', 'ImageIO', 'Photos'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
