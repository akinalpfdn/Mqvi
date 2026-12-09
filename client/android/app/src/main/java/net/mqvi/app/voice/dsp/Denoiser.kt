package net.mqvi.app.voice.dsp

/** A noise suppressor working on fixed frames of 48 kHz mono samples in 16-bit range, in place. */
interface Denoiser {
    val frameSize: Int
    fun process(frame: FloatArray)
    fun close()
}

/** The user's noise reduction choice, as the page names it (voiceSettingsSlice NoiseReductionMode). */
enum class NoiseReduction(val wireName: String) {
    OFF("off"),
    STANDARD("standard"),
    STRONG("strong");

    companion object {
        fun fromWire(name: String?): NoiseReduction = entries.firstOrNull { it.wireName == name } ?: OFF
    }
}
