package ru.genesis.calendar.ui

import ru.genesis.calendar.BuildConfig
import ru.genesis.calendar.auth.UiVisibility

/** Use the drawer's actual destinations and order, including the independent diary and messenger. */
internal fun menuVisibilityDestinations(sharedEnabled: Boolean = true) = mobileDestinations(
    listOfNotNull("Сегодня", "Календарь", "Проекты", "Дневник", "Сообщения", "Привычки",
        when (BuildConfig.GENESIS_APP_EDITION) {
            "orthodox" -> "Церковь"
            "sunna" -> "Ибадат"
            "aurora" -> "Сакральное"
            else -> null
        },
        "Настройки"),
    UiVisibility(), sharedEnabled = sharedEnabled, settingsSubmenus = false)

private fun pairedMenuSections(destination: MobileDestination): Pair<String, String>? = when (destination.page) {
    "Привычки" -> if (destination.section == "Сон и настроение") "habits.sleep" to "habits.habits"
        else "habits.habits" to "habits.sleep"
    "Проекты" -> when (destination.section) {
        "shared" -> "projects.shared" to "projects.personal"
        "personal-projects" -> "projects.personal" to "projects.shared"
        else -> null
    }
    else -> null
}

internal fun menuDestinationVisible(destination: MobileDestination, visibility: UiVisibility): Boolean {
    if (menuVisibilityId(destination.page) in visibility.hiddenMenuItems) return false
    pairedMenuSections(destination)?.let { (own, _) -> return own !in visibility.hiddenSubmenus }
    return when (destination.page) {
        "Сакральное" -> listOf("stoicheion", "theokyklos").any {
            it !in visibility.hiddenMenuItems && "sacred.$it" !in visibility.hiddenSubmenus }
        else -> true
    }
}

internal fun setMenuDestinationVisible(destination: MobileDestination, visibility: UiVisibility, visible: Boolean): UiVisibility {
    val parent = menuVisibilityId(destination.page)
    if (parent.isEmpty()) return visibility // Today and Settings cannot be hidden.
    pairedMenuSections(destination)?.let { (own, sibling) ->
        return if (visible) visibility.copy(hiddenMenuItems = visibility.hiddenMenuItems - parent,
            hiddenSubmenus = (visibility.hiddenSubmenus - own).let {
                if (parent in visibility.hiddenMenuItems) it + sibling else it })
        else if (sibling in visibility.hiddenSubmenus) visibility.copy(hiddenMenuItems = visibility.hiddenMenuItems + parent)
        else visibility.copy(hiddenSubmenus = visibility.hiddenSubmenus + own)
    }
    return visibility.copy(hiddenMenuItems = if (visible) visibility.hiddenMenuItems -
        (if (parent == "sacred") setOf(parent, "stoicheion", "theokyklos") else setOf(parent)) else visibility.hiddenMenuItems + parent)
}
