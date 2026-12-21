# Capacitor reads plugin and nested permission annotations at runtime.
# In the 2.0.0 release R8 reduced the permission lookup to an unconditional throw.
-keepattributes RuntimeVisibleAnnotations,AnnotationDefault
-keep @interface com.getcapacitor.annotation.** { *; }
-keep @interface com.getcapacitor.PluginMethod { *; }
-keep class com.getcapacitor.PluginHandle { *; }
-keep class com.getcapacitor.Plugin {
    public *** getPermissionState(...);
    public *** getPermissionStates(...);
}
-keep class com.getcapacitor.Bridge {
    protected *** getPermissionStates(...);
}
-keep enum com.getcapacitor.PermissionState { *; }

# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile
