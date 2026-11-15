import { crmMonthTool } from "./crm-month";
import { dailyTool } from "./daily";
import { financeSummaryTool } from "./finance-summary";
import { menuStatusTool } from "./menu-status";
import { opsOrdersTool } from "./ops-orders";
import { paymentsTool } from "./payments";
import { pb1Tool } from "./pb1";
import { pb1ProjectionTool } from "./pb1-projection";
import { salesTool } from "./sales";

/** Every tool an agent may use; the guard test reads this list. */
export const agentTools = { facts_daily: dailyTool, reports_sales: salesTool, tax_pb1_recap: pb1Tool, tax_pb1_projection: pb1ProjectionTool, reports_orders_status: opsOrdersTool, reports_payments: paymentsTool, reports_crm_month: crmMonthTool, reports_menu_status: menuStatusTool, reports_finance_summary: financeSummaryTool };
