package ru.genesis.calendar.ui

import android.app.Activity
import android.app.ActivityManager
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.annotation.DrawableRes
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.res.painterResource
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import ru.genesis.calendar.BuildConfig
import ru.genesis.calendar.R

internal val genesisEditionName = when (BuildConfig.GENESIS_APP_EDITION) {
    "sunna" -> "GENESIS.Sunna"
    "orthodox" -> "Genesis.Orthodox"
    "tasker" -> "Genesis Tasker"
    else -> "Genesis.Aurora"
}

internal object GenesisBrandIcon {
    private val launcherLock = Mutex()
    val palettes = listOf("green", "blue", "burgundy", "violet")
    fun palette(value: String) = value.takeIf { it in palettes } ?: "green"
    fun alias(value: String, dark: Boolean): String = "ru.genesis.calendar.Launcher" +
        palette(value).replaceFirstChar { it.uppercase() } + if (dark) "Dark" else "Light"

    @DrawableRes fun drawable(value: String, dark: Boolean): Int = when (BuildConfig.GENESIS_APP_EDITION) {
        "sunna" -> R.drawable.genesis_sunna_mark
        "orthodox" -> R.drawable.genesis_orthodox_mark
        else -> when (palette(value) to dark) {
        "blue" to false -> R.drawable.genesis_brand_blue_light
        "blue" to true -> R.drawable.genesis_brand_blue_dark
        "burgundy" to false -> R.drawable.genesis_brand_burgundy_light
        "burgundy" to true -> R.drawable.genesis_brand_burgundy_dark
        "violet" to false -> R.drawable.genesis_brand_violet_light
        "violet" to true -> R.drawable.genesis_brand_violet_dark
        "green" to true -> R.drawable.genesis_brand_green_dark
            else -> R.drawable.genesis_brand_green_light
        }
    }

    /** MainActivity stays enabled for notifications, updates and existing explicit shortcuts. */
    suspend fun updateLauncher(context: Context, value: String, dark: Boolean) = launcherLock.withLock {
        val manager = context.packageManager
        val desired = alias(value, dark)
        val names = palettes.flatMap { p -> listOf(alias(p, false), alias(p, true)) }
        val changes = (listOf(desired) + names.filter { it != desired }).mapNotNull { name ->
            val component = ComponentName(context.packageName, name)
            val state = if (name == desired) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED
            if (manager.getComponentEnabledSetting(component) == state) null else component to state
        }
        if (changes.isEmpty()) return@withLock
        if (Build.VERSION.SDK_INT >= 33) {
            manager.setComponentEnabledSettings(changes.map { (component, state) ->
                PackageManager.ComponentEnabledSetting(component, state, PackageManager.DONT_KILL_APP)
            })
        } else {
            // Enable first on Android versions without atomic alias updates.
            for ((component, state) in changes)
                manager.setComponentEnabledSetting(component, state, PackageManager.DONT_KILL_APP)
        }
    }

    @Suppress("DEPRECATION")
    fun updateTask(activity: Activity, value: String, dark: Boolean) {
        val image = activity.getDrawable(drawable(value, dark)) ?: return
        val bitmap = Bitmap.createBitmap(192, 192, Bitmap.Config.ARGB_8888)
        image.setBounds(0, 0, 192, 192); image.draw(Canvas(bitmap))
        activity.setTaskDescription(ActivityManager.TaskDescription(activity.getString(R.string.app_name), bitmap))
    }
}

@Composable internal fun GenesisIdentityImage(modifier: Modifier = Modifier) {
    val palette = LocalDarkPalette.current
    val dark = LocalEveningTheme.current
    if (BuildConfig.SUNNA_EDITION || BuildConfig.ORTHODOX_EDITION) {
        val scheme = if (dark) eveningPalette(palette) else daylightPalette(palette)
        Image(painterResource(if (BuildConfig.ORTHODOX_EDITION) R.drawable.genesis_orthodox_symbol else R.drawable.genesis_sunna_symbol), genesisEditionName,
            modifier.clip(CircleShape).background(scheme.surfaceVariant),
            colorFilter = ColorFilter.tint(scheme.primary))
    } else {
        Image(painterResource(GenesisBrandIcon.drawable(palette, dark)), genesisEditionName, modifier)
    }
}
