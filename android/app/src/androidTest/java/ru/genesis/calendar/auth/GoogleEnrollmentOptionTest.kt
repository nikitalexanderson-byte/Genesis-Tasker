package ru.genesis.calendar.auth

import androidx.credentials.GetCredentialRequest
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class GoogleEnrollmentOptionTest {
    private fun roundTrip(enrollment: Boolean): GetSignInWithGoogleOption {
        val option = googleChallengeOption("fixture-client", "fixture-nonce", enrollment)
        val request = GetCredentialRequest.Builder().addCredentialOption(option).build()
        val restored = GetSignInWithGoogleOption.createFrom(request.credentialOptions.single().requestData)
        assertEquals("fixture-client", restored.serverClientId)
        assertEquals("fixture-nonce", restored.nonce)
        return restored
    }

    @Test fun ordinaryLoginRequestsNoExtraClaims() {
        assertTrue(roundTrip(enrollment = false).claims.isNullOrEmpty())
    }

    @Test fun enrollmentRequestsOnlyEssentialAuthTime() {
        val claim = roundTrip(enrollment = true).claims.orEmpty().single()
        assertEquals("auth_time", claim.name)
        assertTrue(claim.essential)
    }
}
