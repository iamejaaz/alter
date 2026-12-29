package com.ejaaz.alter.phone

import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.Signature
import java.security.UnrecoverableKeyException
import java.security.spec.ECGenParameterSpec
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.coroutines.resume

fun ByteArray.b64(): String = Base64.encodeToString(this, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
fun String.unb64(): ByteArray = Base64.decode(this, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
fun ByteArray.hex() = joinToString("") { "%02x".format(it) }
fun sha256(vararg parts: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").run {
    parts.forEach { update(it) }
    digest()
}
fun randomBytes(n: Int) = ByteArray(n).also { SecureRandom().nextBytes(it) }

class KeysGone : Exception()

class Touch(val title: String, val subtitle: String, val text: String = "")

object Keys {
    private const val BOX = "box"
    private const val SIGN = "sign"
    private const val GCM = "AES/GCM/NoPadding"
    private val store by lazy { KeyStore.getInstance("AndroidKeyStore").apply { load(null) } }

    private fun KeyGenParameterSpec.Builder.locked() = apply {
        if (Dev.FREE) return@apply
        setUserAuthenticationRequired(true)
        setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
    }

    suspend fun make(): ByteArray = withContext(Dispatchers.IO) {
        wipe()
        KeyGenerator.getInstance("AES", "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(BOX, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes("GCM").setEncryptionPaddings("NoPadding").setKeySize(256).locked().build())
        }.generateKey()
        KeyPairGenerator.getInstance("EC", "AndroidKeyStore").apply {
            initialize(KeyGenParameterSpec.Builder(SIGN, KeyProperties.PURPOSE_SIGN)
                .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1")).setDigests(KeyProperties.DIGEST_SHA256).locked().build())
        }.generateKeyPair().public.encoded
    }

    fun wipe() {
        runCatching { store.deleteEntry(BOX) }
        runCatching { store.deleteEntry(SIGN) }
    }

    private suspend fun <T> ready(make: () -> T): T = withContext(Dispatchers.IO) {
        try {
            make()
        } catch (e: KeyPermanentlyInvalidatedException) {
            throw KeysGone()
        } catch (e: UnrecoverableKeyException) {
            throw KeysGone()
        }
    }

    suspend fun lock(app: Main, touch: Touch, plain: ByteArray): ByteArray? {
        val cipher = ready { Cipher.getInstance(GCM).apply { init(Cipher.ENCRYPT_MODE, store.getKey(BOX, null) as SecretKey? ?: throw KeysGone()) } }
        if (!confirm(app, touch, BiometricPrompt.CryptoObject(cipher))) return null
        return withContext(Dispatchers.IO) { cipher.iv + cipher.doFinal(plain) }
    }

    suspend fun unlock(app: Main, touch: Touch, sealed: ByteArray): ByteArray? {
        val cipher = ready { Cipher.getInstance(GCM).apply { init(Cipher.DECRYPT_MODE, store.getKey(BOX, null) as SecretKey? ?: throw KeysGone(), GCMParameterSpec(128, sealed, 0, 12)) } }
        if (!confirm(app, touch, BiometricPrompt.CryptoObject(cipher))) return null
        return withContext(Dispatchers.IO) { cipher.doFinal(sealed, 12, sealed.size - 12) }
    }

    suspend fun sign(app: Main, touch: Touch, data: ByteArray): ByteArray? {
        val signature = ready { Signature.getInstance("SHA256withECDSA").apply { initSign(store.getKey(SIGN, null) as PrivateKey? ?: throw KeysGone()) } }
        if (!confirm(app, touch, BiometricPrompt.CryptoObject(signature))) return null
        return withContext(Dispatchers.IO) { signature.run { update(data); sign() } }
    }

    private suspend fun confirm(app: Main, touch: Touch, crypto: BiometricPrompt.CryptoObject): Boolean {
        if (Dev.FREE) return true
        Link.hold(true)
        try {
            return suspendCancellableCoroutine { wait ->
                val cancel = CancellationSignal()
                wait.invokeOnCancellation { cancel.cancel() }
                BiometricPrompt.Builder(app).setTitle(touch.title).setSubtitle(touch.subtitle)
                    .apply { if (touch.text.isNotEmpty()) setDescription(touch.text) }
                    .setAllowedAuthenticators(BIOMETRIC_STRONG or DEVICE_CREDENTIAL)
                    .build()
                    .authenticate(crypto, cancel, app.mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
                        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) { if (wait.isActive) wait.resume(true) }
                        override fun onAuthenticationError(code: Int, text: CharSequence) {
                            if (code == BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT || code == BiometricPrompt.BIOMETRIC_ERROR_LOCKOUT_PERMANENT) app.say("Too many tries. Wait a moment, then try again.")
                            if (wait.isActive) wait.resume(false)
                        }
                    })
            }
        } finally {
            Link.hold(false)
        }
    }

    private fun savedKey(link: ByteArray) = SecretKeySpec(sha256("alter saved".toByteArray(), link), "AES")

    fun seal(link: ByteArray, plain: ByteArray): ByteArray = Cipher.getInstance(GCM).run {
        init(Cipher.ENCRYPT_MODE, savedKey(link))
        iv + doFinal(plain)
    }

    fun open(link: ByteArray, sealed: ByteArray): ByteArray = Cipher.getInstance(GCM).run {
        init(Cipher.DECRYPT_MODE, savedKey(link), GCMParameterSpec(128, sealed, 0, 12))
        doFinal(sealed, 12, sealed.size - 12)
    }
}
