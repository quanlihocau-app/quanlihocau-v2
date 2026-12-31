"use client";

import { useCallback, useEffect, useRef, useState } from "react";

interface LiveCameraCaptureProps {
    label?: string;
    required?: boolean;
    value: string | null;
    onChange: (dataUrl: string | null) => void;
    disabled?: boolean;
}

/**
 * Bắt buộc chụp ảnh trực tiếp từ Camera (Live Camera via getUserMedia).
 * KHÔNG dùng <input type="file"> để ngăn chọn ảnh có sẵn từ thư viện.
 */
export function LiveCameraCapture({
    label = "Chụp ảnh trực tiếp từ Camera",
    required = false,
    value,
    onChange,
    disabled = false,
}: LiveCameraCaptureProps) {
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const [cameraOpen, setCameraOpen] = useState(false);
    const [cameraError, setCameraError] = useState<string | null>(null);

    const stopStream = useCallback(() => {
        if (streamRef.current) {
            for (const track of streamRef.current.getTracks()) {
                track.stop();
            }
            streamRef.current = null;
        }
        setCameraOpen(false);
    }, []);

    useEffect(() => {
        return () => stopStream();
    }, [stopStream]);

    async function openCamera() {
        setCameraError(null);
        if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
            setCameraError(
                "Trình duyệt hoặc thiết bị này không hỗ trợ mở camera trực tiếp. Vui lòng mở bằng trình duyệt Chrome/Safari trên điện thoại và cấp quyền Camera.",
            );
            return;
        }
        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
                audio: false,
            });
            streamRef.current = stream;
            setCameraOpen(true);
            setTimeout(() => {
                if (videoRef.current) {
                    videoRef.current.srcObject = stream;
                    void videoRef.current.play().catch(() => {});
                }
            }, 50);
        } catch {
            setCameraError(
                "Không mở được Camera. Hãy cho phép quyền truy cập Camera trong trình duyệt.",
            );
        }
    }

    function captureFrame() {
        const video = videoRef.current;
        if (!video) return;
        const maxDim = 900;
        const w = video.videoWidth || 800;
        const h = video.videoHeight || 600;
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(w * scale));
        canvas.height = Math.max(1, Math.round(h * scale));
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        // Đóng dấu thời gian UTC+7 lên góc ảnh chống gian lận dùng ảnh cũ
        const vnStamp = new Intl.DateTimeFormat("vi-VN", {
            timeZone: "Asia/Ho_Chi_Minh",
            hour: "2-digit",
            minute: "2-digit",
            day: "2-digit",
            month: "2-digit",
            year: "numeric",
        }).format(new Date());
        ctx.fillStyle = "rgba(0,0,0,0.65)";
        ctx.fillRect(8, canvas.height - 32, 220, 24);
        ctx.fillStyle = "#ffffff";
        ctx.font = "bold 13px sans-serif";
        ctx.fillText(`LIVE ${vnStamp}`, 14, canvas.height - 15);

        const dataUrl = canvas.toDataURL("image/jpeg", 0.72);
        onChange(dataUrl);
        stopStream();
    }

    return (
        <div className="space-y-2">
            <div className="flex items-center justify-between">
                <span className="text-sm font-bold text-[#111827]">
                    {label} {required && <span className="text-[#B91C1C]">*</span>}
                </span>
                <span className="rounded-md bg-[#E8F0EC] px-2 py-0.5 text-[11px] font-bold text-[#1B3B2B]">
                    Chụp trực tiếp
                </span>
            </div>

            {cameraOpen ? (
                <div className="space-y-2 rounded-xl border border-[#1B3B2B] bg-black p-2">
                    <video
                        ref={videoRef}
                        autoPlay
                        playsInline
                        muted
                        className="w-full max-h-64 rounded-lg object-cover"
                    />
                    <div className="flex gap-2">
                        <button
                            type="button"
                            onClick={stopStream}
                            className="min-h-12 flex-1 rounded-lg border border-white/30 bg-white/10 text-sm font-bold text-white cursor-pointer"
                        >
                            Đóng
                        </button>
                        <button
                            type="button"
                            onClick={captureFrame}
                            className="min-h-12 flex-2 rounded-lg bg-[#15803D] text-sm font-bold text-white cursor-pointer"
                        >
                            📸 Chụp ngay
                        </button>
                    </div>
                </div>
            ) : value ? (
                <div className="space-y-2 rounded-xl border border-[#C7DBD0] bg-[#F8FAF8] p-2.5">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                        src={value}
                        alt="Ảnh chụp trực tiếp"
                        className="max-h-48 w-full rounded-lg object-cover"
                    />
                    <div className="flex gap-2">
                        <button
                            type="button"
                            disabled={disabled}
                            onClick={openCamera}
                            className="min-h-12 flex-1 rounded-lg border border-[#E5E7EB] bg-white text-sm font-bold text-[#111827] cursor-pointer"
                        >
                            Chụp lại
                        </button>
                        <button
                            type="button"
                            disabled={disabled}
                            onClick={() => onChange(null)}
                            className="min-h-12 rounded-lg border border-red-200 bg-red-50 px-4 text-sm font-bold text-[#B91C1C] cursor-pointer"
                        >
                            Xóa ảnh
                        </button>
                    </div>
                </div>
            ) : (
                <button
                    type="button"
                    disabled={disabled}
                    onClick={openCamera}
                    className="flex min-h-14 w-full items-center justify-center gap-2 rounded-lg border-2 border-dashed border-[#1B3B2B]/40 bg-[#F8FAF8] px-4 text-sm font-bold text-[#1B3B2B] hover:bg-[#E8F0EC] cursor-pointer disabled:opacity-50"
                >
                    <span>📷 Mở Camera chụp trực tiếp</span>
                </button>
            )}

            {cameraError && (
                <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-[#B91C1C]">
                    {cameraError}
                </p>
            )}
        </div>
    );
}
