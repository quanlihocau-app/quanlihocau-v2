"use client";

/**
 * Phần 8: Trình vẽ hóa đơn khổ 58mm (độ rộng chuẩn 384px) ra Bitmap 1-bit đen trắng
 * để gửi qua Bluetooth/USB đến máy in nhiệt PT-210 — hiển thị tiếng Việt CÓ DẤU sắc nét 100%, không lỗi font!
 */

import { EscPosBuilder } from "@/lib/printing/escpos";

export const THERMAL_58MM_WIDTH_PX = 384;

export interface CheckoutSlip58mmData {
    lakeName: string;
    hutName: string;
    customerName: string;
    cashierName: string;
    printedAt: Date | string;
    // Khúc (1): Tiền vé đã thu trước
    baseTicketPaidVnd: number;
    extensionPaidVnd: number;
    // Khúc (2): Phát sinh trong ca
    drinksAndBaitVnd: number;
    surchargeActualVnd: number;
    surchargeExplain?: string | null;
    // Khúc (3): Cá thu lại
    fishSellBackVnd: number;
    fishWeightKg?: number;
    prizeBonusVnd?: number;
    // Dòng chốt cuối cùng: > 0 KHÁCH ĐÓNG THÊM, < 0 TRẢ LẠI KHÁCH
    settlementVnd: number;
}

export interface ShiftReportSlip58mmData {
    lakeName: string;
    staffName: string;
    shiftStart: Date | string;
    shiftEnd: Date | string;
    // Khối (1): Két tiền mặt
    openingFloatVnd: number;
    cashInTotalVnd: number;
    cashChiTraCaVnd: number;
    cashChiVatVnd: number;
    cashHoanHuyVeVnd: number;
    expectedCashVnd: number;
    actualCashVnd: number;
    cashDifferenceVnd: number;
    differenceReason?: string | null;
    // Khối (2): Chuyển khoản đối chiếu
    transferInVnd: number;
    transferOutVnd: number;
    transferNetVnd: number;
    // Khối (3): Chi tiết phiếu Chi vặt
    pettyCashItems: Array<{ reason: string; amountVnd: number; categoryLabel?: string }>;
    // Khối (4): Bàn giao tiền mặt
    keepForNextShiftVnd: number;
    ownerRemittanceVnd: number;
}

interface RenderLine {
    kind: "center-bold-lg" | "center-bold" | "center" | "section" | "row" | "row-bold" | "sub" | "divider" | "total-box" | "spacer";
    text?: string;
    left?: string;
    right?: string;
}

function fmtVnd(n: number): string {
    return new Intl.NumberFormat("vi-VN").format(Math.abs(Math.trunc(n))) + "đ";
}

function fmtDt(d: Date | string): string {
    return new Intl.DateTimeFormat("vi-VN", {
        timeZone: "Asia/Ho_Chi_Minh",
        hour: "2-digit",
        minute: "2-digit",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
    }).format(typeof d === "string" ? new Date(d) : d);
}

/**
 * Xây danh sách dòng cho Mẫu 1: Phiếu Thanh Toán Trả Cần (3 khúc, tự ẩn mọi dòng 0đ).
 */
export function buildCheckoutSlipLines(data: CheckoutSlip58mmData): RenderLine[] {
    const lines: RenderLine[] = [
        { kind: "center-bold-lg", text: data.lakeName.toUpperCase() },
        { kind: "center-bold", text: "PHIẾU THANH TOÁN TRẢ CẦN" },
        { kind: "center", text: `${data.hutName} · ${fmtDt(data.printedAt)}` },
        { kind: "center", text: `Khách: ${data.customerName} · NV: ${data.cashierName}` },
        { kind: "divider" },
    ];

    // Khúc (1): Tiền vé đã thu trước
    if (data.baseTicketPaidVnd > 0 || data.extensionPaidVnd > 0) {
        lines.push({ kind: "section", text: "1. TIỀN VÉ ĐÃ THU TRƯỚC" });
        if (data.baseTicketPaidVnd > 0) {
            lines.push({ kind: "row", left: "Vé cơ bản", right: fmtVnd(data.baseTicketPaidVnd) });
        }
        if (data.extensionPaidVnd > 0) {
            lines.push({ kind: "row", left: "Tiền nối ca", right: fmtVnd(data.extensionPaidVnd) });
        }
        lines.push({ kind: "divider" });
    }

    // Khúc (2): Phát sinh trong ca
    if (data.drinksAndBaitVnd > 0 || data.surchargeActualVnd > 0) {
        lines.push({ kind: "section", text: "2. PHÁT SINH TRONG CA" });
        if (data.drinksAndBaitVnd > 0) {
            lines.push({ kind: "row", left: "Nước, mồi", right: fmtVnd(data.drinksAndBaitVnd) });
        }
        if (data.surchargeActualVnd > 0) {
            lines.push({ kind: "row", left: "Phụ thu có cá", right: fmtVnd(data.surchargeActualVnd) });
            if (data.surchargeExplain) {
                lines.push({ kind: "sub", text: `(${data.surchargeExplain})` });
            }
        }
        lines.push({ kind: "divider" });
    }

    // Khúc (3): Cá thu lại
    if (data.fishSellBackVnd > 0 || (data.prizeBonusVnd ?? 0) > 0) {
        lines.push({ kind: "section", text: "3. CÁ THU LẠI" });
        if (data.fishSellBackVnd > 0) {
            const label = data.fishWeightKg ? `Cá bán lại (${data.fishWeightKg}kg)` : "Cá bán lại hồ";
            lines.push({ kind: "row", left: label, right: `-${fmtVnd(data.fishSellBackVnd)}` });
        }
        if ((data.prizeBonusVnd ?? 0) > 0) {
            lines.push({ kind: "row", left: "Tiền thưởng giải", right: `-${fmtVnd(data.prizeBonusVnd!)}` });
        }
        lines.push({ kind: "divider" });
    }

    // Dòng chốt cuối cùng in đậm, chữ to
    if (data.settlementVnd < 0) {
        lines.push({
            kind: "total-box",
            left: "TRẢ LẠI KHÁCH",
            right: fmtVnd(Math.abs(data.settlementVnd)),
        });
    } else if (data.settlementVnd > 0) {
        lines.push({
            kind: "total-box",
            left: "KHÁCH ĐÓNG THÊM",
            right: fmtVnd(data.settlementVnd),
        });
    } else {
        lines.push({
            kind: "total-box",
            left: "ĐÃ THANH TOÁN ĐỦ",
            right: "0đ",
        });
    }

    lines.push({ kind: "spacer" });
    lines.push({ kind: "center", text: "Cảm ơn quý khách & Hẹn gặp lại!" });
    return lines;
}

/**
 * Xây danh sách dòng cho Mẫu 2: Phiếu Báo Cáo Giao Ca (4 khối + 4 dòng ký tên, tự ẩn dòng 0đ).
 */
export function buildShiftReportSlipLines(data: ShiftReportSlip58mmData): RenderLine[] {
    const lines: RenderLine[] = [
        { kind: "center-bold-lg", text: data.lakeName.toUpperCase() },
        { kind: "center-bold", text: "PHIẾU BÁO CÁO GIAO CA" },
        { kind: "center", text: `NV: ${data.staffName}` },
        { kind: "center", text: `${fmtDt(data.shiftStart)} → ${fmtDt(data.shiftEnd)}` },
        { kind: "divider" },
        { kind: "section", text: "1. KÉT TIỀN MẶT" },
    ];

    if (data.openingFloatVnd > 0) {
        lines.push({ kind: "row", left: "Quỹ đầu ca", right: fmtVnd(data.openingFloatVnd) });
    }
    if (data.cashInTotalVnd > 0) {
        lines.push({ kind: "row", left: "Tổng Thu tiền mặt", right: `+${fmtVnd(data.cashInTotalVnd)}` });
    }
    if (data.cashChiTraCaVnd > 0) {
        lines.push({ kind: "row", left: "Chi trả cá TM", right: `-${fmtVnd(data.cashChiTraCaVnd)}` });
    }
    if (data.cashChiVatVnd > 0) {
        lines.push({ kind: "row", left: "Chi vặt TM", right: `-${fmtVnd(data.cashChiVatVnd)}` });
    }
    if (data.cashHoanHuyVeVnd > 0) {
        lines.push({ kind: "row", left: "Hoàn hủy vé TM", right: `-${fmtVnd(data.cashHoanHuyVeVnd)}` });
    }
    lines.push({ kind: "row-bold", left: "Tồn lý thuyết", right: fmtVnd(data.expectedCashVnd) });
    lines.push({ kind: "row-bold", left: "Thực tế đếm được", right: fmtVnd(data.actualCashVnd) });
    if (data.cashDifferenceVnd !== 0) {
        const prefix = data.cashDifferenceVnd > 0 ? "Thừa +" : "Thiếu -";
        lines.push({
            kind: "row-bold",
            left: "Chênh lệch",
            right: `${prefix}${fmtVnd(data.cashDifferenceVnd)}`,
        });
        if (data.differenceReason) {
            lines.push({ kind: "sub", text: `Lý do: ${data.differenceReason}` });
        }
    }

    // Khối (2): Chuyển khoản đối chiếu
    if (data.transferInVnd > 0 || data.transferOutVnd > 0) {
        lines.push({ kind: "divider" });
        lines.push({ kind: "section", text: "2. CHUYỂN KHOẢN ĐỐI CHIẾU" });
        if (data.transferInVnd > 0) {
            lines.push({ kind: "row", left: "Tổng Thu CK", right: `+${fmtVnd(data.transferInVnd)}` });
        }
        if (data.transferOutVnd > 0) {
            lines.push({ kind: "row", left: "Tổng Chi CK", right: `-${fmtVnd(data.transferOutVnd)}` });
        }
        lines.push({ kind: "row-bold", left: "Còn lại CK", right: fmtVnd(data.transferNetVnd) });
    }

    // Khối (3): Chi tiết danh sách phiếu Chi vặt
    if (data.pettyCashItems.length > 0) {
        lines.push({ kind: "divider" });
        lines.push({ kind: "section", text: `3. CHI TIẾT CHI VẶT (${data.pettyCashItems.length})` });
        for (const item of data.pettyCashItems) {
            lines.push({
                kind: "row",
                left: item.reason.slice(0, 22),
                right: fmtVnd(item.amountVnd),
            });
        }
    }

    // Khối (4): Bàn giao tiền mặt
    lines.push({ kind: "divider" });
    lines.push({ kind: "section", text: "4. BÀN GIAO TIỀN MẶT" });
    if (data.keepForNextShiftVnd > 0) {
        lines.push({
            kind: "row",
            left: "Để lại két ca sau",
            right: fmtVnd(data.keepForNextShiftVnd),
        });
    }
    lines.push({
        kind: "total-box",
        left: "NỘP CHỦ HỒ",
        right: fmtVnd(data.ownerRemittanceVnd),
    });

    // 4 dòng trống ký tên
    lines.push({ kind: "divider" });
    lines.push({ kind: "row", left: "Người giao (Ký tên)", right: "Người nhận (Ký tên)" });
    lines.push({ kind: "spacer" });
    lines.push({ kind: "spacer" });
    lines.push({ kind: "spacer" });
    lines.push({ kind: "spacer" });

    return lines;
}

/**
 * Vẽ danh sách dòng lên HTML Canvas rộng 384px và xuất ra mảng byte ESC/POS Raster Bitmap (GS v 0).
 */
export function renderLinesToEscPosBitmap(lines: RenderLine[]): Uint8Array {
    if (typeof document === "undefined") {
        throw new Error("Canvas bitmap renderer chỉ chạy trên trình duyệt.");
    }

    const width = THERMAL_58MM_WIDTH_PX;
    const padX = 8;
    const lineHeight = (line: RenderLine): number => {
        switch (line.kind) {
            case "center-bold-lg":
                return 34;
            case "total-box":
                return 48;
            case "divider":
                return 16;
            case "spacer":
                return 22;
            case "sub":
                return 20;
            default:
                return 26;
        }
    };

    const totalHeight = Math.max(
        64,
        16 + lines.reduce((sum, l) => sum + lineHeight(l), 0) + 16,
    );

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = totalHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Không khởi tạo được Canvas 2D.");

    // Nền trắng tuyệt đối, chữ đen tuyệt đối để in nhiệt sắc nét
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, width, totalHeight);
    ctx.fillStyle = "#000000";
    ctx.textBaseline = "middle";

    let y = 16;
    for (const line of lines) {
        const h = lineHeight(line);
        const cy = y + h / 2;

        if (line.kind === "center-bold-lg") {
            ctx.font = "bold 22px Arial, sans-serif";
            ctx.textAlign = "center";
            ctx.fillText(line.text ?? "", width / 2, cy, width - padX * 2);
        } else if (line.kind === "center-bold") {
            ctx.font = "bold 18px Arial, sans-serif";
            ctx.textAlign = "center";
            ctx.fillText(line.text ?? "", width / 2, cy, width - padX * 2);
        } else if (line.kind === "center") {
            ctx.font = "15px Arial, sans-serif";
            ctx.textAlign = "center";
            ctx.fillText(line.text ?? "", width / 2, cy, width - padX * 2);
        } else if (line.kind === "section") {
            ctx.font = "bold 16px Arial, sans-serif";
            ctx.textAlign = "left";
            ctx.fillText(line.text ?? "", padX, cy, width - padX * 2);
        } else if (line.kind === "sub") {
            ctx.font = "italic 13px Arial, sans-serif";
            ctx.textAlign = "left";
            ctx.fillText(line.text ?? "", padX + 6, cy, width - padX * 2 - 6);
        } else if (line.kind === "row" || line.kind === "row-bold") {
            ctx.font = line.kind === "row-bold" ? "bold 16px Arial, sans-serif" : "15px Arial, sans-serif";
            ctx.textAlign = "left";
            ctx.fillText(line.left ?? "", padX, cy, width * 0.62);
            ctx.textAlign = "right";
            ctx.fillText(line.right ?? "", width - padX, cy, width * 0.36);
        } else if (line.kind === "total-box") {
            ctx.strokeStyle = "#000000";
            ctx.lineWidth = 2;
            ctx.strokeRect(padX, y + 4, width - padX * 2, h - 8);
            ctx.font = "bold 18px Arial, sans-serif";
            ctx.textAlign = "left";
            ctx.fillText(line.left ?? "", padX + 8, cy, width * 0.54);
            ctx.font = "bold 20px Arial, sans-serif";
            ctx.textAlign = "right";
            ctx.fillText(line.right ?? "", width - padX - 8, cy, width * 0.42);
        } else if (line.kind === "divider") {
            ctx.strokeStyle = "#000000";
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.moveTo(padX, cy);
            ctx.lineTo(width - padX, cy);
            ctx.stroke();
            ctx.setLineDash([]);
        }

        y += h;
    }

    // Chuyển RGBA Canvas -> 1-bit Monochrome Raster Bitmap (widthBytes = 384 / 8 = 48)
    const imageData = ctx.getImageData(0, 0, width, totalHeight).data;
    const widthBytes = Math.ceil(width / 8);
    const raster = new Uint8Array(widthBytes * totalHeight);

    for (let row = 0; row < totalHeight; row++) {
        for (let col = 0; col < width; col++) {
            const idx = (row * width + col) * 4;
            const lum =
                0.299 * imageData[idx] +
                0.587 * imageData[idx + 1] +
                0.114 * imageData[idx + 2];
            if (lum < 160) {
                raster[row * widthBytes + (col >> 3)] |= 0x80 >> (col & 7);
            }
        }
    }

    const builder = new EscPosBuilder(32, "ascii-normalized");
    builder.align("center");
    builder.rasterBitmap(widthBytes, totalHeight, raster);
    builder.feed(3);
    builder.cut();
    return builder.build();
}
