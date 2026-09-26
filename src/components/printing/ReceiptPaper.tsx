"use client";

import { useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { columnsFor, dotsFor, type Block } from "@/lib/printing/layout";
import { rasterDataUrl } from "@/lib/printing/raster";

/*
 * A thermal ticket drawn on screen from the same layout blocks the printer gets, so what staff see is
 * what prints: the same line breaks, sizes, logo and QR code. Used by the receipt editor in Studio.
 */

function QrBlock({ data, moduleSize }: { data: string; moduleSize: number }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    QRCode.toString(data, { type: "svg", margin: 0, errorCorrectionLevel: "M" })
      .then((out) => live && setSvg(out))
      .catch(() => live && setSvg(null));
    return () => {
      live = false;
    };
  }, [data]);
  return (
    <div className="receipt-paper-qr" style={{ width: `${Math.min(moduleSize * 4.5, 42)}%` }} role="img" aria-label={`Kode QR: ${data}`}>
      {svg ? <span dangerouslySetInnerHTML={{ __html: svg }} /> : null}
    </div>
  );
}

function ImageBlock({ width, height, data, paperDots }: { width: number; height: number; data: string; paperDots: number }) {
  const src = useMemo(() => rasterDataUrl({ width, height, data }), [width, height, data]);
  return (
    <div className="receipt-paper-image">
      {/* eslint-disable-next-line @next/next/no-img-element -- a generated bitmap, not a remote image */}
      <img src={src} alt="" style={{ width: `${(width / paperDots) * 100}%` }} />
    </div>
  );
}

export function ReceiptPaper({ blocks, paperWidthMm, label }: { blocks: readonly Block[]; paperWidthMm: 58 | 80; label: string }) {
  const columns = columnsFor(paperWidthMm);
  const dots = dotsFor(paperWidthMm);
  return (
    <figure className="receipt-paper" data-paper={paperWidthMm} aria-label={label}>
      <div className="receipt-paper-body" style={{ width: `${columns}ch` }}>
        {blocks.map((block, index) => {
          switch (block.type) {
            case "text":
              return (
                <div key={index} className="receipt-paper-line" data-size={block.size} data-align={block.align} data-bold={block.bold || undefined}>
                  {block.text || " "}
                </div>
              );
            case "rule":
              return (
                <div key={index} className="receipt-paper-line" aria-hidden="true">
                  {block.char.repeat(columns)}
                </div>
              );
            case "feed":
              return <div key={index} className="receipt-paper-feed" style={{ height: `${block.lines * 1.25}em` }} aria-hidden="true" />;
            case "qr":
              return <QrBlock key={index} data={block.data} moduleSize={block.moduleSize} />;
            case "image":
              return <ImageBlock key={index} width={block.width} height={block.height} data={block.data} paperDots={dots} />;
            case "cut":
              return (
                <div key={index} className="receipt-paper-cut" aria-hidden="true">
                  potong
                </div>
              );
          }
        })}
      </div>
    </figure>
  );
}
