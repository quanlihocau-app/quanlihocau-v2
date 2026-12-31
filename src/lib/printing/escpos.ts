/**
 * ESC/POS Command generator and text formatter for 58mm Thermal Printers (32 chars/line).
 */

export function removeVietnameseTones(str: string): string {
    return str
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/đ/g, "d")
        .replace(/Đ/g, "D");
}

function wrapLine(value: string, width: number): string[] {
    if (value.length === 0) return [""];
    if (value.length <= width) return [value];
    const lines: string[] = [];
    let remaining = value;
    while (remaining.length > width) {
        let end = remaining.lastIndexOf(" ", width);
        if (end <= 0) end = width;
        lines.push(remaining.slice(0, end));
        remaining = remaining.slice(end).replace(/^ +/, "");
    }
    if (remaining.length > 0) lines.push(remaining);
    return lines;
}

/**
 * Giữ đủ chữ. Dòng quá 32 ký tự xuống dòng, không cắt bằng dấu lửng.
 * Giá nằm cuối dòng cuối, nếu còn chỗ.
 */
export function formatTwoColumns(
    left: string,
    right: string,
    width = 32,
): string {
    const leftText = left.trim();
    const rightText = right.trim();
    if (rightText.length === 0) return wrapLine(leftText, width).join("\n");
    if (rightText.length >= width) {
        return [...wrapLine(leftText, width), ...wrapLine(rightText, width)].join("\n");
    }
    if (leftText.length + 1 + rightText.length <= width) {
        return leftText + " ".repeat(width - leftText.length - rightText.length) + rightText;
    }
    const lastWidth = width - rightText.length - 1;
    const lines: string[] = [];
    let remaining = leftText;
    while (remaining.length > lastWidth) {
        const limit = remaining.length > width ? width : lastWidth;
        let end = remaining.lastIndexOf(" ", limit);
        if (end <= 0) end = limit;
        lines.push(remaining.slice(0, end));
        remaining = remaining.slice(end).replace(/^ +/, "");
    }
    const spaces = Math.max(1, width - remaining.length - rightText.length);
    lines.push(remaining + " ".repeat(spaces) + rightText);
    return lines.join("\n");
}

export function formatDivider(char = "-", width = 32): string {
    return char.repeat(width);
}

export class EscPosBuilder {
    private buffer: number[] = [];
    private charsPerLine: number;
    private defaultEncoding: "utf-8" | "ascii-normalized";

    constructor(charsPerLine = 32, defaultEncoding: "utf-8" | "ascii-normalized" = "ascii-normalized") {
        this.charsPerLine = charsPerLine;
        this.defaultEncoding = defaultEncoding;
        this.init();
    }

    /**
     * ESC @ - Initialize printer
     */
    init(): this {
        this.buffer.push(0x1b, 0x40);
        return this;
    }

    /**
     * ESC a n - Select justification
     */
    align(alignment: "left" | "center" | "right"): this {
        let n = 0;
        if (alignment === "center") n = 1;
        if (alignment === "right") n = 2;
        this.buffer.push(0x1b, 0x61, n);
        return this;
    }

    /**
     * ESC E n - Turn emphasized mode on/off
     */
    bold(enable = true): this {
        this.buffer.push(0x1b, 0x45, enable ? 1 : 0);
        return this;
    }

    /**
     * GS ! n - Select character size (1 to 2)
     */
    size(widthMul = 1, heightMul = 1): this {
        const w = Math.min(2, Math.max(1, widthMul)) - 1;
        const h = Math.min(2, Math.max(1, heightMul)) - 1;
        const n = (w << 4) | h;
        this.buffer.push(0x1d, 0x21, n);
        return this;
    }

    /** ESC M n — Font B uses 9 x 17 dots on compatible 203 dpi printers. */
    font(font: "A" | "B"): this {
        this.buffer.push(0x1b, 0x4d, font === "B" ? 1 : 0);
        return this;
    }

    /** ESC 3 n — Set line spacing in printer dots. */
    lineSpacing(dots = 24): this {
        this.buffer.push(0x1b, 0x33, Math.max(1, Math.min(255, Math.round(dots))));
        return this;
    }

    /**
     * Invert colors (white on black)
     */
    invert(enable = true): this {
        this.buffer.push(0x1d, 0x42, enable ? 1 : 0);
        return this;
    }

    /**
     * Append text with encoding
     */
    text(
        content: string,
        options?: { encoding?: "utf-8" | "ascii-normalized" },
    ): this {
        const encoding = options?.encoding ?? this.defaultEncoding;
        const formatted = encoding === "ascii-normalized" ? removeVietnameseTones(content) : content;

        const bytes = new TextEncoder().encode(formatted);
        for (let i = 0; i < bytes.length; i++) {
            this.buffer.push(bytes[i]);
        }
        return this;
    }

    /**
     * Append a line of text followed by newline (LF)
     */
    line(
        content = "",
        options?: { encoding?: "utf-8" | "ascii-normalized" },
    ): this {
        if (content) {
            this.text(content, options);
        }
        this.buffer.push(0x0a);
        return this;
    }

    /**
     * Append two columns of text justified left and right
     */
    twoCols(
        left: string,
        right: string,
        options?: { encoding?: "utf-8" | "ascii-normalized" },
    ): this {
        const encoding = options?.encoding ?? this.defaultEncoding;
        const normLeft = encoding === "ascii-normalized" ? removeVietnameseTones(left) : left;
        const normRight = encoding === "ascii-normalized" ? removeVietnameseTones(right) : right;
        const formatted = formatTwoColumns(normLeft, normRight, this.charsPerLine);
        for (const row of formatted.split("\n")) {
            this.line(row, { encoding: "utf-8" });
        }
        return this;
    }

    /**
     * Divider line (e.g. --------------------------------)
     */
    divider(char = "-"): this {
        return this.line(formatDivider(char, this.charsPerLine));
    }

    /**
     * Feed n lines
     */
    feed(lines = 1): this {
        for (let i = 0; i < lines; i++) {
            this.buffer.push(0x0a);
        }
        return this;
    }

    /**
     * Standard ESC/POS QR Code (Model 2)
     */
    qrCode(data: string, size = 5): this {
        const bytes = new TextEncoder().encode(data);
        const len = bytes.length + 3;
        const pL = len % 256;
        const pH = Math.floor(len / 256);

        this.align("center");

        // Set QR model 2
        this.buffer.push(0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00);
        // Set QR size (1-16)
        this.buffer.push(0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, size);
        // Set error correction level M (48=L, 49=M, 50=Q, 51=H)
        this.buffer.push(0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x31);
        // Store data in symbol storage area
        this.buffer.push(0x1d, 0x28, 0x6b, pL, pH, 0x31, 0x50, 0x30);
        for (let i = 0; i < bytes.length; i++) {
            this.buffer.push(bytes[i]);
        }
        // Print symbol
        this.buffer.push(0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30);
        this.feed(1);
        this.align("left");
        return this;
    }

    /**
     * GS V 66 0 - Partial paper cut (if supported)
     */
    cut(): this {
        this.buffer.push(0x1d, 0x56, 0x42, 0x00);
        return this;
    }

    /**
     * GS v 0 — Print Raster Bit Image (chuẩn PT-210 khổ 58mm, 384 dots = 48 bytes/row)
     */
    rasterBitmap(widthBytes: number, heightDots: number, data: Uint8Array): this {
        const xL = widthBytes & 0xff;
        const xH = (widthBytes >> 8) & 0xff;
        const yL = heightDots & 0xff;
        const yH = (heightDots >> 8) & 0xff;
        this.buffer.push(0x1d, 0x76, 0x30, 0x00, xL, xH, yL, yH);
        for (let i = 0; i < data.length; i++) {
            this.buffer.push(data[i]);
        }
        return this;
    }

    /**
     * Get compiled ESC/POS byte array
     */
    build(): Uint8Array {
        return new Uint8Array(this.buffer);
    }
}
