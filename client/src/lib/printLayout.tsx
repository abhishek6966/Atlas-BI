// Fixed-size charts for the print report. On screen a chart measures its container
// (Recharts' ResponsiveContainer). When a report prints, the browser lays the page
// out at paper width, not at the width the screen measured, so every chart in the
// report is given explicit pixel sizes worked out from the paper's content width.
import {
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  type ReactElement,
  type ReactNode,
} from "react";
import { ResponsiveContainer } from "recharts";

/** Pixel width a widget may use inside its card, or null when it is drawn on screen. */
export const PrintWidth = createContext<number | null>(null);
export const usePrintWidth = () => useContext(PrintWidth);

/** A chart of the given height: fixed to the card's width in the report, responsive elsewhere. */
export function Fit({
  height,
  children,
}: {
  height: number;
  children: ReactNode;
}) {
  const width = usePrintWidth();
  if (width != null && isValidElement(children)) {
    // Print charts are a little shorter than on screen so more of them fit on a page.
    const h = Math.max(140, Math.round(height * 0.8));
    return (
      <div style={{ width, height: h, overflow: "hidden" }}>
        {cloneElement(children as ReactElement<any>, { width, height: h })}
      </div>
    );
  }
  return (
    <ResponsiveContainer width="100%" height={height}>
      {children as ReactElement}
    </ResponsiveContainer>
  );
}

/** Content width (px, at 96 dpi) of the report page for each paper size. */
export const PAGE_PX = { a4: (186 / 25.4) * 96, letter: 7.55 * 96 } as const;
