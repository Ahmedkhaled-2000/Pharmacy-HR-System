# Preserve ONNX Runtime native classes & bindings
-keep class ai.onnxruntime.** { *; }
-dontwarn ai.onnxruntime.**

# Preserve Google ML Kit Face Detection & Vision classes
-keep class com.google.mlkit.** { *; }
-keep class com.google.android.gms.internal.mlkit_vision_face.** { *; }
-dontwarn com.google.mlkit.**

# Preserve Flutter embeddings, ExoPlayer / VideoPlayer, and plugins
-keep class io.flutter.app.** { *; }
-keep class io.flutter.plugin.** { *; }
-keep class io.flutter.view.** { *; }
-keep class com.pharma.employee.pharma_employee_app.** { *; }
-keepclassmembers class * {
    @androidx.annotation.Keep <methods>;
}

# Preserve Gson / JSON serialization models
-keepattributes Signature
-keepattributes *Annotation*
