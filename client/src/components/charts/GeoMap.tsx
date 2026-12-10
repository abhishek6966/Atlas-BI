// Offline choropleth: world countries (world-atlas 110m) or US states
// (us-atlas 10m), bundled with the app and loaded on demand. No tiles, no
// API keys, works in the desktop app and on a free host.
import { useEffect, useMemo, useState } from "react";
import { geoAlbersUsa, geoEqualEarth, geoPath } from "d3-geo";
import { feature } from "topojson-client";
import { resolveCountry, resolveState, type GeoKind } from "@shared/geo";
import { sequential } from "@/lib/palette";

type Shape = { id: string; name: string; d: string; c: [number, number] };
const cache: Partial<Record<GeoKind, Promise<Shape[]>>> = {};
const W = 800;
const H = 420;

function load(kind: GeoKind): Promise<Shape[]> {
  if (!cache[kind]) {
    cache[kind] = (
      kind === "us"
        ? import("us-atlas/states-10m.json")
        : import("world-atlas/countries-110m.json")
    ).then((m: any) => {
      const topo = m.default || m;
      const obj = kind === "us" ? topo.objects.states : topo.objects.countries;
      const fc = feature(topo, obj) as any;
      const features = fc.features.filter((f: any) => f.id !== "010"); // drop Antarctica
      const proj = kind === "us" ? geoAlbersUsa() : geoEqualEarth();
      proj.fitSize([W, H], { type: "FeatureCollection", features } as any);
      const path = geoPath(proj);
      return features
        .map((f: any) => ({
          id: String(f.id),
          name: f.properties?.name || String(f.id),
          d: path(f) || "",
          c: path.centroid(f) as [number, number],
        }))
        .filter((s: Shape) => s.d);
    });
  }
  return cache[kind]!;
}

export default function GeoMap({
  rows,
  dim,
  metric,
  kind,
  base,
  dark,
  format,
  onPick,
  active,
}: {
  rows: Record<string, any>[];
  dim: string;
  metric: string;
  kind: GeoKind;
  base: string;
  dark: boolean;
  format: (v: number) => string;
  onPick?: (value: string) => void;
  active?: string | null;
}) {
  const [shapes, setShapes] = useState<Shape[] | null>(null);
  const [hover, setHover] = useState<{
    x: number;
    y: number;
    name: string;
    value: number | null;
  } | null>(null);
  useEffect(() => {
    let live = true;
    load(kind).then((s) => live && setShapes(s));
    return () => {
      live = false;
    };
  }, [kind]);
  const { byId, max, missing } = useMemo(() => {
    const byId = new Map<string, { value: number; raw: string }>();
    const missing: string[] = [];
    for (const r of rows) {
      const raw = String(r[dim] ?? "");
      const e = kind === "us" ? resolveState(raw) : resolveCountry(raw);
      const v = Number(r[metric]);
      if (!e || !isFinite(v)) {
        if (raw && raw !== "(blank)") missing.push(raw);
        continue;
      }
      const prev = byId.get(e.id);
      byId.set(e.id, { value: (prev?.value || 0) + v, raw: prev?.raw || raw });
    }
    const max = Math.max(0, ...Array.from(byId.values()).map((x) => x.value));
    return { byId, max, missing };
  }, [rows, dim, metric, kind]);
  const scale = useMemo(() => sequential(base, dark), [base, dark]);
  if (!shapes)
    return <div className="h-[260px] animate-pulse rounded-md bg-muted/60" />;
  const shown = new Set(shapes.map((s) => s.id));
  const offMap =
    Array.from(byId.keys()).filter((id) => !shown.has(id)).length +
    missing.length;
  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="xMidYMid meet"
        className="mx-auto block w-full"
        style={{ aspectRatio: `${W} / ${H}`, maxHeight: 300 }}
        role="img"
        aria-label="Map"
      >
        {shapes.map((s) => {
          const hit = byId.get(s.id);
          const fill = hit
            ? scale(max > 0 ? Math.sqrt(Math.max(0, hit.value) / max) : 0)
            : dark
              ? "hsl(220 10% 22%)"
              : "hsl(220 14% 92%)";
          const dim_ = active && hit && hit.raw !== active ? 0.35 : 1;
          return (
            <path
              key={s.id}
              d={s.d}
              fill={fill}
              opacity={dim_}
              stroke={dark ? "hsl(220 10% 12%)" : "#fff"}
              strokeWidth={0.6}
              className={
                hit
                  ? "cursor-pointer transition-opacity hover:opacity-80"
                  : undefined
              }
              onMouseMove={(e) => {
                const box = (
                  e.currentTarget.ownerSVGElement as SVGSVGElement
                ).getBoundingClientRect();
                setHover({
                  x: e.clientX - box.left,
                  y: e.clientY - box.top,
                  name: s.name,
                  value: hit ? hit.value : null,
                });
              }}
              onMouseLeave={() => setHover(null)}
              onClick={() => hit && onPick?.(hit.raw)}
            />
          );
        })}
      </svg>
      {hover && (
        <div
          className="pointer-events-none absolute z-10 rounded-md border bg-popover px-2 py-1 text-xs shadow-md"
          style={{ left: Math.min(hover.x + 12, 9999), top: hover.y + 8 }}
        >
          <div className="font-medium">{hover.name}</div>
          <div className="tabular text-muted-foreground">
            {hover.value == null ? "No data" : format(hover.value)}
          </div>
        </div>
      )}
      <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <div className="flex items-center gap-1.5">
          <span className="tabular">{format(0)}</span>
          <span
            className="h-2 w-24 rounded-full"
            style={{
              background: `linear-gradient(90deg, ${scale(0)}, ${scale(0.5)}, ${scale(1)})`,
            }}
          />
          <span className="tabular">{format(max)}</span>
        </div>
        {offMap > 0 && (
          <span title={missing.slice(0, 12).join(", ")}>
            {offMap} place{offMap === 1 ? "" : "s"} too small or unrecognised to
            draw
          </span>
        )}
      </div>
    </div>
  );
}
