import "webextension-polyfill"
import { registerMessageRouter } from "@/background/message-router"
import { startPersistenceTopology } from "@/background/persistence-readiness"
import { registerPortRouter } from "@/background/port-router"
import { initializeBackgroundStartup } from "@/background/startup"
import { registerTabLifecycle } from "@/background/tab-lifecycle"

/**
 * The persistence topology starts first and hands its readiness to startup,
 * because every durable recovery task startup runs needs an owner that can
 * answer. Routing registers after and is not gated on it: an incoming request
 * waits on the same promise inside the persistence client, not on the order
 * these lines happen to run in.
 */
const persistenceReady = startPersistenceTopology()
void initializeBackgroundStartup(persistenceReady)
registerPortRouter()
registerMessageRouter()
registerTabLifecycle()
