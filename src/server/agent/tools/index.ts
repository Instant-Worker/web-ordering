import { dailyTool } from "./daily";
import { salesTool } from "./sales";

/** Every tool an agent may use; the guard test reads this list. */
export const agentTools = { facts_daily: dailyTool, reports_sales: salesTool };
