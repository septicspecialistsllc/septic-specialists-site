package com.septicspecialistsllc.team

import android.app.Application
import com.stripe.stripeterminal.TerminalApplicationDelegate
import com.stripe.stripeterminal.taptopay.TapToPay

/** Stripe reads cards in its own locked-down process, which starts a second copy of this class. Nothing of ours should run there. */
class TeamApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        if (TapToPay.isInTapToPayProcess()) return
        TerminalApplicationDelegate.onCreate(this)
    }
}
