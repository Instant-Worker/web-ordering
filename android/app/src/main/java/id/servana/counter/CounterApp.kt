package id.servana.counter

import android.app.Application
import id.servana.counter.telemetry.Telemetry

class CounterApp : Application() {
    override fun onCreate() {
        super.onCreate()
        Telemetry.init(this)
    }
}
