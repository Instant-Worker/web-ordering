package id.servana.counter.bridge

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LegacyCallGateTest {
    private fun call(token: Any?) = JSONObject().put("id", 1).put("method", "secureGet").put("token", token ?: JSONObject.NULL)

    @Test
    fun `only a call with the current page's token is answered`() {
        val gate = LegacyCallGate()
        assertFalse("nothing issued yet", gate.accepts(call("00")))
        val token = gate.issue()
        assertTrue(gate.accepts(call(token)))
        assertFalse("no token, as an iframe would send", gate.accepts(call(null)))
        assertFalse(gate.accepts(JSONObject().put("id", 1).put("method", "print")))
        assertFalse(gate.accepts(call(token.dropLast(1))))
        assertFalse(gate.accepts(call(token.uppercase())))
    }

    @Test
    fun `a new page load or leaving Counter retires the old token`() {
        val gate = LegacyCallGate()
        val first = gate.issue()
        val second = gate.issue()
        assertNotEquals(first, second)
        assertFalse(gate.accepts(call(first)))
        assertTrue(gate.accepts(call(second)))
        gate.revoke()
        assertFalse(gate.accepts(call(second)))
    }

    @Test
    fun `injecting the shim again reuses the page's token`() {
        val gate = LegacyCallGate()
        val token = gate.issue()
        assertEquals(token, gate.current())
        assertTrue("a shim injected at page start still works", gate.accepts(call(token)))
        gate.revoke()
        assertNull(gate.current())
    }

    @Test
    fun `the shim sends its token with every call`() {
        val token = LegacyCallGate().issue()
        assertTrue(bridgeShim(token).contains("var token = \"$token\";"))
        assertTrue(bridgeShim(token).contains("token: token"))
        assertTrue(BRIDGE_SHIM.contains("var token = null;"))
    }

    @Test(expected = IllegalArgumentException::class)
    fun `the shim refuses a token that could break out of the script`() {
        bridgeShim("\"; alert(1); \"")
    }
}
