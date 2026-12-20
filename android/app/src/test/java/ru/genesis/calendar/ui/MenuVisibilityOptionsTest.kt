package ru.genesis.calendar.ui

import org.junit.Assert.*
import org.junit.Test
import ru.genesis.calendar.BuildConfig
import ru.genesis.calendar.auth.UiVisibility

class MenuVisibilityOptionsTest {
    @Test fun optionsFollowTheDrawerAndIncludeDiaryAndMessagesWithoutSharedProjects() {
        val options = menuVisibilityDestinations()
        val practice = if (BuildConfig.SUNNA_EDITION) "Ибадат" else "Оракул"
        assertEquals(listOf("Сегодня", "Календарь", "Дела личные", "Дела общие", "Личные сообщения", "Дневник", "Привычки", "Сон и настроение", practice, "Настройки"), options.map { it.title })
        val pages = options.map { it.page }.distinct()
        assertTrue(mobileDestinations(pages, UiVisibility(), false, false).any { it.page == "Сообщения" })
        for (page in listOf("Дневник", "Сообщения")) {
            val destination = options.first { it.page == page }
            val hidden = setMenuDestinationVisible(destination, UiVisibility(), false)
            assertFalse(menuDestinationVisible(destination, hidden))
            assertFalse(mobileDestinations(pages, hidden, false, false).any { it.page == page })
            assertTrue(menuDestinationVisible(destination, setMenuDestinationVisible(destination, hidden, true)))
        }
    }
    @Test fun sharedAndPersonalAffairsAreAdjacentAndUseIndependentRoutes() {
        val options = menuVisibilityDestinations()
        val personal = options.single { it.section == "personal-projects" }
        val shared = options.single { it.section == "shared" }
        assertEquals(options.indexOf(personal) + 1, options.indexOf(shared))
        assertFalse(menuVisibilityDestinations(false).any { it.section == "shared" })

        val hiddenShared = setMenuDestinationVisible(shared, UiVisibility(), false)
        assertFalse(menuDestinationVisible(shared, hiddenShared))
        assertTrue(menuDestinationVisible(personal, hiddenShared))
        val pages = options.map { it.page }.distinct()
        assertFalse(mobileDestinations(pages, hiddenShared, true, false).any { it.section == "shared" })
    }
    @Test fun habitsAndSleepCanBeHiddenIndependentlyWithoutBreakingLegacySubmenuConstraints() {
        val options = menuVisibilityDestinations()
        val habits = options.first { it.title == "Привычки" }
        val sleep = options.first { it.title == "Сон и настроение" }
        var visibility = setMenuDestinationVisible(habits, UiVisibility(), false)
        assertFalse(menuDestinationVisible(habits, visibility)); assertTrue(menuDestinationVisible(sleep, visibility))
        visibility = setMenuDestinationVisible(sleep, visibility, false)
        assertFalse(menuDestinationVisible(habits, visibility)); assertFalse(menuDestinationVisible(sleep, visibility))
        assertFalse(setOf("habits.habits", "habits.sleep").all { it in visibility.hiddenSubmenus })
        visibility = setMenuDestinationVisible(habits, visibility, true)
        assertTrue(menuDestinationVisible(habits, visibility)); assertFalse(menuDestinationVisible(sleep, visibility))
        for(page in listOf("Сегодня", "Настройки"))assertEquals(visibility, setMenuDestinationVisible(options.first { it.page == page }, visibility, false))
    }
}
