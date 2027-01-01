package expo.modules.appiconswitcher

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class AppIconSwitcherModule : Module() {
  private val defaultIconName = "AppIconDial"
  private val iconAliasMap: LinkedHashMap<String, String> = linkedMapOf(
    "AppIconDial" to ".MainActivityAliasDial",
    "AppIconPrism" to ".MainActivityAliasPrism",
    "AppIconMultitool" to ".MainActivityAliasMultitool",
    "AppIconDeck" to ".MainActivityAliasDeck",
    "AppIconDebug" to ".MainActivityAliasDebug",
  )

  override fun definition() = ModuleDefinition {
    Name("AppIconSwitcher")

    Function("isSupported") {
      true
    }

    Function("getCurrentIconName") {
      val context = appContext.reactContext ?: return@Function null
      getCurrentIconNameInternal(context)
    }

    AsyncFunction("setAlternateIconAsync") { iconName: String? ->
      val context = appContext.reactContext
        ?: return@AsyncFunction mapOf(
          "ok" to false,
          "iconName" to null,
          "error" to "React context unavailable",
        )

      val normalized = iconName?.takeIf { it.isNotEmpty() } ?: defaultIconName
      if (!iconAliasMap.containsKey(normalized)) {
        return@AsyncFunction mapOf(
          "ok" to false,
          "iconName" to getCurrentIconNameInternal(context),
          "error" to "Unknown alternate icon name: $normalized",
        )
      }

      val current = getCurrentIconNameInternal(context)
      if (current == normalized) {
        return@AsyncFunction mapOf(
          "ok" to true,
          "iconName" to normalized,
        )
      }

      try {
        val pm = context.packageManager
        val targetSuffix = iconAliasMap.getValue(normalized)
        val targetComponent = resolveComponentName(context, targetSuffix)

        // Enable the target alias first to avoid a brief state with no launcher icon.
        pm.setComponentEnabledSetting(
          targetComponent,
          PackageManager.COMPONENT_ENABLED_STATE_ENABLED,
          PackageManager.DONT_KILL_APP,
        )

        for ((name, aliasSuffix) in iconAliasMap) {
          if (name == normalized) continue
          val component = resolveComponentName(context, aliasSuffix)
          val currentState = pm.getComponentEnabledSetting(component)
          if (currentState != PackageManager.COMPONENT_ENABLED_STATE_DISABLED) {
            pm.setComponentEnabledSetting(
              component,
              PackageManager.COMPONENT_ENABLED_STATE_DISABLED,
              PackageManager.DONT_KILL_APP,
            )
          }
        }

        mapOf(
          "ok" to true,
          "iconName" to normalized,
        )
      } catch (e: Exception) {
        mapOf(
          "ok" to false,
          "iconName" to getCurrentIconNameInternal(context),
          "error" to (e.message ?: e.javaClass.simpleName),
        )
      }
    }
  }

  private fun resolveComponentName(context: Context, aliasSuffix: String): ComponentName {
    val pkg = context.packageName
    return ComponentName(pkg, "$pkg$aliasSuffix")
  }

  private fun getCurrentIconNameInternal(context: Context): String? {
    val pm = context.packageManager
    for ((iconName, aliasSuffix) in iconAliasMap) {
      val component = resolveComponentName(context, aliasSuffix)
      val state = runCatching { pm.getComponentEnabledSetting(component) }
        .getOrDefault(PackageManager.COMPONENT_ENABLED_STATE_DEFAULT)
      if (state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED) {
        return iconName
      }
    }
    return null
  }
}
