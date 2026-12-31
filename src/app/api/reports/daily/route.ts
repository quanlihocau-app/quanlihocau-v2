import { NextResponse } from "next/server";

import { Role } from "@/generated/prisma/client";
import { getPondAlertSettings } from "@/lib/fraud-alerts";
import { loadShiftReport } from "@/lib/reports/shift-report";
import { sanitizeDailyReportForStaff } from "@/lib/shift-blind-close";
import {
    AuthenticationError,
    ForbiddenError,
    requireTenantContext,
} from "@/lib/tenant";

const ALLOWED_ROLES = [Role.OWNER, Role.MANAGER, Role.STAFF];

export async function GET(request: Request) {
    try {
        const tenantContext = await requireTenantContext(ALLOWED_ROLES);
        const requestedShiftId = new URL(request.url).searchParams.get("shiftId");
        const [report, alertSettings] = await Promise.all([
            loadShiftReport(tenantContext.lakeId, requestedShiftId),
            getPondAlertSettings(tenantContext.lakeId),
        ]);

        const safeReport = sanitizeDailyReportForStaff(
            report as unknown as Record<string, unknown>,
            tenantContext.role,
            alertSettings.allowStaffViewExpectedCash,
        );

        return NextResponse.json(safeReport);
    } catch (error) {
        if (error instanceof AuthenticationError) {
            return NextResponse.json({ error: error.message }, { status: 401 });
        }
        if (error instanceof ForbiddenError) {
            return NextResponse.json({ error: error.message }, { status: 403 });
        }
        return NextResponse.json({ error: "Đã xảy ra lỗi khi tải báo cáo ca." }, { status: 500 });
    }
}
