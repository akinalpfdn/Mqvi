package net.mqvi.app.voice

/** Read the two synchronized SMIL tracks in mqvi-loader.svg once, without starting another WebView. */
internal class LogoFrames(svg: String) {
    private fun String.attribute(name: String) = substringAfter("$name=\"").substringBefore('"')
    private fun String.numbers() = split(';').map { it.trim().toFloat() }.toFloatArray()

    private val shape = svg.substringAfter("<animate attributeName=\"d\"").substringBefore("/>")
    val times = shape.attribute("keyTimes").numbers()
    val widths = svg.substringAfter("<animate attributeName=\"stroke-width\"").attribute("values").numbers()
    val points = shape.attribute("values").split(';').map { path ->
        path.trim().split(' ', 'M', 'L').filter { it.isNotEmpty() }.map { it.toFloat() }.toFloatArray()
    }
    val colors = Regex("stop-color: #([0-9a-fA-F]{6})").findAll(svg)
        .map { it.groupValues[1].toInt(16) or (0xff shl 24) }.toList().toIntArray()

    // CSS @keyframes pop, repeated four times over the five-second path animation.
    val beats = floatArrayOf(0f, .36f, .46f, .64f, .77f, .89f, 1f)
    val scaleX = floatArrayOf(1f, 1f, .93f, 1.11f, .95f, 1.02f, 1f)
    val scaleY = floatArrayOf(1f, 1f, 1.05f, .9f, 1.06f, .98f, 1f)

    // The SVG holds each of its four shapes for the first 36% of that beat.
    // Reuse the posted frame during that hold without shifting the moving frames.
    fun sampleTime(fraction: Float): Float {
        val beat = fraction * 4f
        val start = beat.toInt()
        return if (beat - start <= beats[1]) start / 4f else fraction
    }

    init {
        require(times.first() == 0f && times.last() == 1f && times.asList().zipWithNext().all { it.first < it.second })
        require(colors.size == 3 && widths.size == times.size && points.size == times.size)
        require(points.all { it.size == points.first().size && it.size >= 4 && it.size % 2 == 0 })
    }
}
