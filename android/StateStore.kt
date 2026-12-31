package app.myut.mobile

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Local encrypted JSON state store using Android Keystore AES-256-GCM + AtomicFile
 * with optimistic revision locking.
 */
internal class StateStore(dir: File, name: String = "myut-state.bin", private val alias: String = "myut_state_key_v1") {
    private val file = AtomicFile(File(dir, name))

    private fun secretKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(alias, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey()
    }

    private fun revisionOf(bytes: ByteArray): String {
        if (bytes.isEmpty()) return "0"
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.take(8).joinToString("") { "%02x".format(it) }
    }

    private fun readPlainBytes(): ByteArray {
        val raw = runCatching { file.readFully() }.getOrNull() ?: return ByteArray(0)
        if (raw.size < 13) return ByteArray(0)
        return runCatching {
            val iv = raw.copyOfRange(0, 12)
            val cipherText = raw.copyOfRange(12, raw.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, iv))
            cipher.doFinal(cipherText)
        }.getOrDefault(ByteArray(0))
    }

    private fun writePlainBytes(plain: ByteArray) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, secretKey())
        val iv = cipher.iv
        val enc = cipher.doFinal(plain)
        val out = file.startWrite()
        try {
            out.write(iv)
            out.write(enc)
            file.finishWrite(out)
        } catch (e: Exception) {
            file.failWrite(out)
            throw e
        }
    }

    @Synchronized
    fun read(): JSONObject {
        val plain = readPlainBytes()
        val rev = revisionOf(plain)
        val data = if (plain.isEmpty()) JSONObject() else runCatching {
            JSONObject(String(plain, Charsets.UTF_8))
        }.getOrDefault(JSONObject())
        return JSONObject().put("revision", rev).put("data", data)
    }

    @Synchronized
    fun save(expectedRev: String, body: String): JSONObject {
        val current = readPlainBytes()
        val curRev = revisionOf(current)
        if (expectedRev.isNotBlank() && expectedRev != "0" && curRev != "0" && expectedRev != curRev) {
            val data = runCatching { JSONObject(String(current, Charsets.UTF_8)) }.getOrDefault(JSONObject())
            return JSONObject().put("conflict", true).put("revision", curRev).put("data", data)
        }
        val bytes = body.toByteArray(Charsets.UTF_8)
        writePlainBytes(bytes)
        return JSONObject().put("revision", revisionOf(bytes))
    }
}
