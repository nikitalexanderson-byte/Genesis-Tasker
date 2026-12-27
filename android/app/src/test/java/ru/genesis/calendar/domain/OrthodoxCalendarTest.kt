package ru.genesis.calendar.domain

import java.time.LocalDate
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Test

class OrthodoxCalendarTest {
    @Test fun paschaAndJulianDisplayPreserveCivilDates() {
        val easter = LocalDate.of(2026, 4, 12)
        assertEquals(easter, OrthodoxCalendar.pascha(2026))
        assertEquals(OrthodoxCalendar.JulianDate(2026, 3, 30), OrthodoxCalendar.julian(easter))
        assertEquals(easter, OrthodoxCalendar.civil(2026, 3, 30))
    }

    @Test fun JulianLeapDayFormatsAsFebruaryWithoutGregorianRollover() {
        val leap = OrthodoxCalendar.civil(2100, 2, 29)
        assertEquals("29 February 2100", OrthodoxCalendar.format(leap, Locale.ENGLISH))
        assertEquals(leap, OrthodoxCalendar.month(leap).end)
    }
}
