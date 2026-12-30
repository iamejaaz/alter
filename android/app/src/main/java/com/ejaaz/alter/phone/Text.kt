package com.ejaaz.alter.phone

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.text.SpannableString
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextDirectionHeuristics
import android.text.TextPaint
import android.text.style.ClickableSpan
import android.text.style.ForegroundColorSpan
import android.text.style.MetricAffectingSpan
import android.text.style.RelativeSizeSpan
import android.text.style.StrikethroughSpan
import android.text.style.StyleSpan
import android.text.style.SubscriptSpan
import android.text.style.SuperscriptSpan
import android.util.TypedValue
import android.view.MotionEvent
import android.view.View
import android.widget.TextView

sealed class Block {
    data class Para(val text: String) : Block()
    data class Head(val level: Int, val text: String) : Block()
    data class Item(val depth: Int, val mark: String, val text: String) : Block()
    data class Quote(val text: String) : Block()
    data class Code(val lang: String, val text: String) : Block()
    data class Table(val rows: List<List<String>>, val sides: List<Int>, val more: Int) : Block()
    data object Rule : Block()
}

fun rightToLeft(text: String) = TextDirectionHeuristics.FIRSTSTRONG_LTR.isRtl(text, 0, text.length)
fun View.side(right: Boolean) { layoutDirection = if (right) View.LAYOUT_DIRECTION_RTL else View.LAYOUT_DIRECTION_LTR }

object Blocks {
    private val fold = Regex("</?details[^>]*>", RegexOption.IGNORE_CASE)
    private val summary = Regex("<summary>(.*?)</summary>", RegexOption.IGNORE_CASE)
    private val head = Regex("^ {0,3}(#{1,6})\\s+(.*)$", RegexOption.DOT_MATCHES_ALL)
    private val rule = Regex("^ {0,3}(?:(?:-\\s*){3,}|(?:\\*\\s*){3,}|(?:_\\s*){3,})$")
    private val item = Regex("^(\\s*)([-*+]|\\d{1,9}[.)])\\s+(.*)$", RegexOption.DOT_MATCHES_ALL)
    private val quote = Regex("^ {0,3}> ?(.*)$")
    private val cell = Regex("^:?-+:?$")
    private const val ROWS = 100
    private const val LONG = 4000

    private fun fence(line: String): Triple<String, String, String>? {
        if ("```" !in line && "~~~" !in line) return null
        val from = line.indexOfFirst { !it.isWhitespace() }
        var to = from
        while (to < line.length && line[to] == line[from]) to++
        if (to - from < 3 || line[from] != '`' && line[from] != '~' || line.indexOf('`', to) >= 0) return null
        return Triple(line.substring(0, from), line.substring(from, to), line.substring(to))
    }

    private fun cells(line: String): List<String> {
        val out = ArrayList<String>()
        val part = StringBuilder()
        var code = false
        val body = line.trim().removePrefix("|")
        var i = 0
        while (i < body.length) {
            val c = body[i]
            when {
                c == '\\' && body.getOrNull(i + 1) == '|' -> { part.append('|'); i++ }
                c == '`' -> { code = !code; part.append(c) }
                c == '|' && !code -> { out += part.toString().trim(); part.clear() }
                else -> part.append(c)
            }
            i++
        }
        if (part.isNotBlank()) out += part.toString().trim()
        return out
    }

    private fun sides(line: String?): List<Int>? {
        if (line == null || line.length > 2000 || '-' !in line || '|' !in line) return null
        val parts = cells(line)
        if (parts.isEmpty() || !parts.all { cell.matches(it) }) return null
        return parts.map { if (it.endsWith(":")) if (it.startsWith(":")) 1 else 2 else 0 }
    }

    fun live(source: String): List<Block> {
        val from = source.lastIndexOf('\n') + 1
        val line = source.substring(from)
        val inFence = source.lineSequence().count { it.trimStart().startsWith("```") } % 2 == 1
        if (inFence || line.isEmpty()) return of(source)
        var part = line.trimEnd('*')
        val stars = line.length - part.length
        if (part.isBlank()) return of(source)
        if (stars == 2 && part.last().isWhitespace()) return of(source.substring(0, from) + part)
        part = line
        if (part.count { it == '`' } % 2 == 1) part = if (part.endsWith('`')) part.dropLast(1) else "$part`"
        else if (part.windowed(2).count { it == "**" } % 2 == 1) part = part.trimEnd() + if (part.endsWith('*') && !part.endsWith("**")) "*" else "**"
        return of(source.substring(0, from) + part)
    }

    private fun unfolded(lines: List<String>): List<String> {
        var code = false
        return lines.flatMap { line ->
            if (fence(line) != null) code = !code
            if (code || line.length > LONG || !line.contains("<details", true) && !line.contains("</details", true) && !line.contains("<summary", true)) listOf(line)
            else fold.replace(line, "").replace(summary, "\n\n**$1**\n\n").split('\n')
        }
    }

    fun of(source: String): List<Block> {
        val out = ArrayList<Block>()
        val lines = source.replace("\r\n", "\n").split('\n').let { if (source.contains("<details", true)) unfolded(it) else it }
        val para = StringBuilder()
        val indents = ArrayList<Int>()
        fun flush() {
            if (para.isNotBlank()) out += Block.Para(para.toString().trim('\n').trimEnd())
            para.clear()
        }
        var i = 0
        while (i < lines.size) {
            val line = lines[i]
            val open = fence(line)
            if (open != null) {
                flush()
                val (space, mark, lang) = open
                val text = StringBuilder()
                i++
                while (i < lines.size) {
                    val end = lines[i].trim()
                    if (end.length >= mark.length && end.all { it == mark[0] }) break
                    if (text.isNotEmpty() || lines[i - 1] !== line) text.append('\n')
                    text.append(if (lines[i].take(space.length).isBlank()) lines[i].drop(space.length) else lines[i])
                    i++
                }
                out += Block.Code(lang.trim().substringBefore(' ').take(24), text.toString().trimEnd())
                i++
                continue
            }
            val sum = line.trim().let { if (it.startsWith("$$")) "$$" else if (it.startsWith("\\[")) "\\]" else null }
            if (sum != null && line.indexOf(sum, line.indexOfFirst { !it.isWhitespace() } + 2) < 0) {
                val to = (i + 1..minOf(i + 60, lines.size - 1)).firstOrNull { sum in lines[it] }
                if (to != null) {
                    flush()
                    out += Block.Para(lines.subList(i, to + 1).joinToString("\n") { it.trim() })
                    i = to + 1
                    continue
                }
            }
            if (line.isBlank()) {
                flush()
                i++
                continue
            }
            val short = line.length <= LONG
            val table = if (short && '|' in line && cells(line).size > 1) sides(lines.getOrNull(i + 1)) else null
            if (table != null) {
                flush()
                val rows = arrayListOf(cells(line))
                i += 2
                var more = 0
                while (i < lines.size && '|' in lines[i] && lines[i].isNotBlank()) {
                    if (rows.size <= ROWS) rows += cells(lines[i]) else more++
                    i++
                }
                out += Block.Table(rows, table, more)
                continue
            }
            val h = if (short && line.trimStart().startsWith('#')) head.matchEntire(line) else null
            val li = if (short) item.matchEntire(line) else null
            val q = if (line.trimStart().startsWith('>')) quote.matchEntire(line) else null
            when {
                h != null -> { flush(); out += Block.Head(h.groupValues[1].length, h.groupValues[2].trimEnd().trimEnd('#').trimEnd()) }
                para.isNotBlank() && line.trim().let { it.length > 1 && it.all { c -> c == '=' } } -> { val title = para.trim().toString(); para.clear(); out += Block.Head(1, title) }
                short && rule.matches(line) -> { flush(); out += Block.Rule }
                li != null -> {
                    flush()
                    val indent = li.groupValues[1].fold(0) { n, c -> n + if (c == '\t') 4 else 1 }
                    if (out.lastOrNull() !is Block.Item && indent == 0) indents.clear()
                    while (indents.isNotEmpty() && indents.last() > indent) indents.removeAt(indents.size - 1)
                    if (indents.isEmpty() || indents.last() < indent) indents += indent
                    val mark = li.groupValues[2]
                    out += Block.Item(minOf(indents.size - 1, 5), if (mark[0].isDigit()) mark else "•", li.groupValues[3])
                }
                q != null -> {
                    flush()
                    val last = out.lastOrNull()
                    val joins = i > 0 && lines[i - 1].trimStart().startsWith('>')
                    if (last is Block.Quote && joins) out[out.size - 1] = Block.Quote(last.text + "\n" + q.groupValues[1]) else out += Block.Quote(q.groupValues[1])
                }
                line[0].isWhitespace() && para.isEmpty() && out.lastOrNull() is Block.Item -> {
                    val last = out.last() as Block.Item
                    out[out.size - 1] = last.copy(text = last.text + "\n" + line.trim())
                }
                else -> { if (para.isNotEmpty()) para.append('\n'); para.append(line) }
            }
            i++
        }
        flush()
        return out
    }
}

class Mono(private val scale: Float) : MetricAffectingSpan() {
    private fun set(p: TextPaint) {
        p.typeface = Typeface.MONOSPACE
        p.textSize *= scale
    }
    override fun updateMeasureState(p: TextPaint) = set(p)
    override fun updateDrawState(p: TextPaint) = set(p)
}

class Web(val url: String, private val color: Int) : ClickableSpan() {
    override fun onClick(view: View) = Main.now?.let { it.sheet { linkSheet(it, url) } } ?: Unit
    override fun updateDrawState(p: TextPaint) {
        p.color = color
        p.isUnderlineText = true
    }
}

fun webAddress(text: String): String? {
    if (text.length > 4000 || text.any { it.isWhitespace() || it.isISOControl() }) return null
    val uri = runCatching { java.net.URI(text) }.getOrNull() ?: return null
    return text.takeIf { uri.scheme?.lowercase() in setOf("http", "https") && !uri.host.isNullOrEmpty() }
}

class Inline(private val look: Look) {
    private companion object {
        const val MARKS = "\\`*_~[!<hw&\$"
        const val DEPTH = 8
        const val LIMIT = 40_000
        val NAMES = mapOf("&amp;" to "&", "&lt;" to "<", "&gt;" to ">", "&quot;" to "\"", "&#39;" to "'", "&nbsp;" to "\u00a0")
    }

    fun of(text: String): CharSequence {
        if (text.length > LIMIT) return text
        val out = SpannableStringBuilder()
        run(out, text, 0, text.length, 0, HashMap())
        return out
    }

    private fun mark(out: SpannableStringBuilder, from: Int, vararg spans: Any) {
        if (out.length > from) spans.forEach { out.setSpan(it, from, out.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }
    }

    private fun find(s: String, what: String, from: Int, end: Int, missing: HashMap<String, Int>): Int {
        val known = missing[what]
        if (known != null && from >= known && end <= s.length) return -1
        val at = s.indexOf(what, from)
        if (at < 0) missing[what] = from
        return if (at < 0 || at + what.length > end) -1 else at
    }

    private fun run(out: SpannableStringBuilder, s: String, start: Int, end: Int, depth: Int, missing: HashMap<String, Int>) {
        var i = start
        while (i < end) {
            val c = s[i]
            if (c !in MARKS) { out.append(c); i++; continue }
            val next = math(out, s, i, end, missing).takeIf { it > 0 } ?: when (c) {
                '\\' -> if (i + 1 < end && !s[i + 1].isLetterOrDigit() && !s[i + 1].isWhitespace()) { out.append(s[i + 1]); i + 2 } else 0
                '`' -> code(out, s, i, end, missing)
                '*', '_', '~' -> strong(out, s, i, end, depth, missing)
                '[' -> link(out, s, i, end, depth, missing)
                '!' -> if (i + 1 < end && s[i + 1] == '[') link(out, s, i + 1, end, depth, missing) else 0
                '<' -> angle(out, s, i, end, depth, missing)
                'h', 'w' -> bare(out, s, i, end)
                else -> NAMES.entries.firstOrNull { s.startsWith(it.key, i) && i + it.key.length <= end }?.let { out.append(it.value); i + it.key.length } ?: 0
            }
            if (next > 0) i = next else { out.append(c); i++ }
        }
    }

    private fun math(out: SpannableStringBuilder, s: String, i: Int, end: Int, missing: HashMap<String, Int>): Int {
        val after = s.getOrNull(i + 1)
        val to = when {
            s[i] == '\\' && (after == '(' || after == '[') -> find(s, if (after == '(') "\\)" else "\\]", i + 2, end, missing) + 2
            s[i] == '$' && after == '$' -> find(s, "$$", i + 2, end, missing) + 2
            s[i] == '$' -> single(s, i, end) + 1
            else -> 0
        }
        if (to <= i + 2) return 0
        val from = out.length
        out.append(s, i, to)
        mark(out, from, Mono(.9f))
        return to
    }

    private fun single(s: String, i: Int, end: Int): Int {
        var to = i + 1
        while (to < end && s[to] != '$' && s[to] != '\n') to++
        if (to >= end || s[to] != '$' || s[i + 1].isWhitespace() || s[i + 1] in "/,)") return -1
        val last = s[to - 1]
        val next = s.getOrNull(to + 1)
        val joined = last in "-+=.,;&@_" && next != null && (next in 'a'..'z' || next in 'A'..'Z' || next in "_{(")
        return if (last.isWhitespace() || last in "/:" || joined || next?.isDigit() == true) -1 else to
    }

    private fun code(out: SpannableStringBuilder, s: String, i: Int, end: Int, missing: HashMap<String, Int>): Int {
        var n = 1
        while (i + n < end && s[i + n] == '`') n++
        val ticks = "`".repeat(minOf(n, 6))
        val close = find(s, ticks, i + n, end, missing)
        if (close < 0) { out.append(s, i, i + n); return i + n }
        val from = out.length
        out.append(s.substring(i + n, close).let { if (it.length > 2 && it.startsWith(' ') && it.endsWith(' ')) it.trim() else it })
        mark(out, from, Mono(.9f))
        return close + ticks.length
    }

    private fun strong(out: SpannableStringBuilder, s: String, i: Int, end: Int, depth: Int, missing: HashMap<String, Int>): Int {
        val c = s[i]
        val two = i + 1 < end && s[i + 1] == c
        if (c == '~' && !two || depth >= DEPTH) return 0
        val sign = if (two) "$c$c" else "$c"
        val from = i + sign.length
        if (from >= end || s[from].isWhitespace() || i > 0 && s[i - 1] == '/' || s.startsWith("/*", from) || c == '_' && i > 0 && s[i - 1].isLetterOrDigit()) { out.append(sign); return from }
        var close = find(s, sign, from, end, missing)
        var tries = 0
        while (close > 0 && tries++ < 20 && (s[close - 1].isWhitespace() || !two && s[close - 1] == '/' || close == from || c == '_' && close + sign.length < end && s[close + sign.length].isLetterOrDigit() || !two && close + 1 < end && s[close + 1] == c)) {
            close = find(s, sign, if (!two && close + 1 < end && s[close + 1] == c) close + 2 else close + 1, end, missing)
        }
        if (close < 0 || tries > 20) { out.append(sign); return from }
        while (two && close + 2 < end && s[close + 2] == c) close++
        val at = out.length
        run(out, s, from, close, depth + 1, missing)
        mark(out, at, if (c == '~') StrikethroughSpan() else StyleSpan(if (two) Typeface.BOLD else Typeface.ITALIC))
        return close + sign.length
    }

    private fun link(out: SpannableStringBuilder, s: String, i: Int, end: Int, depth: Int, missing: HashMap<String, Int>): Int {
        if (depth >= DEPTH) return 0
        if (find(s, "](", i + 1, end, missing) < 0) return 0
        var close = i + 1
        var inner = 1
        while (close < end && close - i <= 1000) {
            if (s[close] == '\\') close++ else if (s[close] == '[') inner++ else if (s[close] == ']' && --inner == 0) break
            close++
        }
        if (inner != 0 || close + 1 >= end || s[close + 1] != '(') return 0
        var open = 1
        var at = close + 2
        while (at < end && at - close < 4000) {
            if (s[at] == '(') open++ else if (s[at] == ')' && --open == 0) break
            at++
        }
        if (at >= end || open != 0) return 0
        val url = webAddress(s.substring(close + 2, at).trim().substringBefore(' ').trim('<', '>'))
        val from = out.length
        run(out, s, i + 1, close, depth + 1, missing)
        if (out.length == from) out.append(url ?: "")
        if (url != null) mark(out, from, Web(url, look.link))
        return at + 1
    }

    private fun angle(out: SpannableStringBuilder, s: String, i: Int, end: Int, depth: Int, missing: HashMap<String, Int>): Int {
        val close = find(s, ">", i, end, missing)
        if (close < 0 || close - i > 4000) return 0
        val inside = s.substring(i + 1, close)
        if (inside.lowercase() in setOf("br", "br/", "br /")) { out.append('\n'); return close + 1 }
        val from = out.length
        val tag = inside.lowercase()
        if (tag in setOf("kbd", "sub", "sup") && depth < DEPTH) {
            val to = find(s, "</$inside>", close + 1, end, missing)
            if (to < 0) return 0
            run(out, s, close + 1, to, depth + 1, missing)
            if (tag == "kbd") mark(out, from, Mono(.9f)) else mark(out, from, if (tag == "sub") SubscriptSpan() else SuperscriptSpan(), RelativeSizeSpan(.75f))
            return to + inside.length + 3
        }
        val url = webAddress(inside) ?: return 0
        out.append(inside)
        mark(out, from, Web(url, look.link))
        return close + 1
    }

    private fun bare(out: SpannableStringBuilder, s: String, i: Int, end: Int): Int {
        val short = s.startsWith("www.", i)
        if (!short && !s.startsWith("http://", i) && !s.startsWith("https://", i) || i > 0 && (s[i - 1].isLetterOrDigit() || short && s[i - 1] in "/.@-_")) return 0
        var at = i
        while (at < end && !s[at].isWhitespace() && s[at] !in "<>\"`|") at++
        while (at > i && s[at - 1] in ".,;:!?'*_~") at--
        if (s[at - 1] == ')' && s.substring(i, at).let { u -> u.count { it == ')' } > u.count { it == '(' } }) at--
        val shown = s.substring(i, at)
        if (short && shown.indexOf('.', 4) < 0) return 0
        val url = webAddress(if (short) "https://$shown" else shown) ?: return 0
        val from = out.length
        out.append(shown)
        mark(out, from, Web(url, look.link))
        return at
    }
}

private val WORDS = ("abstract and as async await break case catch class const continue def default defer del do elif else end enum except export extends false final finally fn for from func function " +
    "go if impl implements import in interface is let loop match mod mut new nil none not null of or override package pass private protected pub public raise return self static struct super switch then this " +
    "throw trait true try type typeof undefined unless until use val var void when where while with yield select insert update delete create table join left right on group by order limit echo export fi done sudo").split(' ').toHashSet()

fun paintCode(look: Look, text: String, lang: String): CharSequence {
    if (text.length > 20_000 || lang.lowercase() in setOf("text", "txt", "plain", "")) return text
    val out = SpannableString(text)
    if (lang.lowercase() in setOf("diff", "patch")) {
        var from = 0
        for (line in text.split('\n')) {
            val color = when {
                line.startsWith("+") -> look.ok
                line.startsWith("-") -> look.danger
                line.startsWith("@@") -> look.comment
                else -> 0
            }
            if (color != 0) out.setSpan(ForegroundColorSpan(color), from, from + line.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            from += line.length + 1
        }
        return out
    }
    val hash = lang.lowercase() in setOf("py", "python", "sh", "bash", "zsh", "shell", "yaml", "yml", "toml", "ruby", "rb", "r", "ini", "dockerfile", "makefile", "conf")
    val slash = !hash && lang.lowercase() !in setOf("sql", "html", "xml", "json", "css")
    val sql = lang.lowercase() == "sql"
    fun color(from: Int, to: Int, color: Int) = out.setSpan(ForegroundColorSpan(color), from, to, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    var i = 0
    while (i < text.length) {
        val c = text[i]
        val from = i
        when {
            hash && c == '#' && (i == 0 || text[i - 1].isWhitespace()) || slash && text.startsWith("//", i) && (i == 0 || text[i - 1] != ':') || sql && text.startsWith("--", i) -> {
                while (i < text.length && text[i] != '\n') i++
                color(from, i, look.comment)
            }
            !hash && text.startsWith("/*", i) -> {
                i = text.indexOf("*/", i + 2).let { if (it < 0) text.length else it + 2 }
                color(from, i, look.comment)
            }
            c == '"' || c == '\'' || c == '`' -> {
                val three = c != '`' && text.startsWith("$c$c$c", i)
                if (three) i = text.indexOf("$c$c$c", i + 3).let { if (it < 0) text.length else it + 3 }
                else {
                    i++
                    while (i < text.length && text[i] != c && (text[i] != '\n' || c == '`')) i += if (text[i] == '\\') 2 else 1
                    i = minOf(i + 1, text.length)
                }
                color(from, i, look.string)
            }
            c.isDigit() -> {
                while (i < text.length && (text[i].isLetterOrDigit() || text[i] == '.' || text[i] == '_')) i++
                color(from, i, look.number)
            }
            c.isLetter() || c == '_' -> {
                while (i < text.length && (text[i].isLetterOrDigit() || text[i] == '_')) i++
                val word = text.substring(from, i)
                if ((if (sql) word.lowercase() else word) in WORDS) color(from, i, look.keyword)
            }
            else -> i++
        }
    }
    return out
}

@SuppressLint("AppCompatCustomView")
class Rich(context: Context, private val look: Look, size: Float = 16f) : TextView(context) {
    private val chip = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = look.inline }
    private var held: Web? = null

    init {
        setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
        setTextColor(look.body)
        includeFontPadding = false
        setLineSpacing(0f, 1.32f)
        textDirection = TEXT_DIRECTION_FIRST_STRONG
        breakStrategy = android.graphics.text.LineBreaker.BREAK_STRATEGY_SIMPLE
        hyphenationFrequency = android.text.Layout.HYPHENATION_FREQUENCY_NONE
    }

    override fun onDraw(c: Canvas) {
        val content = text
        val lay = layout
        if (content is Spanned && lay != null) {
            c.save()
            c.translate(totalPaddingLeft.toFloat(), totalPaddingTop.toFloat())
            val side = dp(2).toFloat()
            for (span in content.getSpans(0, content.length, Mono::class.java)) {
                val from = content.getSpanStart(span)
                val to = content.getSpanEnd(span)
                val first = lay.getLineForOffset(from)
                val last = lay.getLineForOffset(to)
                for (line in first..last) {
                    val a = if (line == first) lay.getPrimaryHorizontal(from) else lay.getLineLeft(line)
                    val b = if (line == last) lay.getPrimaryHorizontal(to) else lay.getLineRight(line)
                    if (a == b) continue
                    val base = lay.getLineBaseline(line)
                    c.drawRoundRect(minOf(a, b) - side, base + paint.ascent() - side / 2, maxOf(a, b) + side, base + paint.descent() + side / 2, side * 2.5f, side * 2.5f, chip)
                }
            }
            c.restore()
        }
        super.onDraw(c)
    }

    private fun webAt(e: MotionEvent): Web? {
        val content = text as? Spanned ?: return null
        val lay = layout ?: return null
        val x = e.x - totalPaddingLeft
        val y = (e.y - totalPaddingTop).toInt()
        val line = lay.getLineForVertical(y)
        if (y < 0 || y > lay.height || x < lay.getLineLeft(line) - dp(6) || x > lay.getLineRight(line) + dp(6)) return null
        val at = lay.getOffsetForHorizontal(line, x)
        return content.getSpans(at, at, Web::class.java).firstOrNull()
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(e: MotionEvent): Boolean {
        if (isTextSelectable) return super.onTouchEvent(e)
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> held = webAt(e)
            MotionEvent.ACTION_UP -> {
                val web = held
                held = null
                if (web != null && web === webAt(e) && e.eventTime - e.downTime < 400) {
                    cancelLongPress()
                    isPressed = false
                    web.onClick(this)
                    return true
                }
            }
            MotionEvent.ACTION_CANCEL -> held = null
        }
        return super.onTouchEvent(e) || held != null
    }
}
