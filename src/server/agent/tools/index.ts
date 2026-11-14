import { dailyTool } from "./daily";
import { pb1Tool } from "./pb1";
import { salesTool } from "./sales";

/** Every tool an agent may use; the guard test reads this list. */
export const agentTools = { facts_daily: dailyTool, reports_sales: salesTool, tax_pb1_recap: pb1Tool };
