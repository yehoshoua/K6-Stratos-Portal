'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, GripHorizontal, Plus, Trash2 } from 'lucide-react';
import { usePreferences } from '@/components/PreferencesContext';
import {
  K6Stage,
  parseStagesFromScript,
  updateStagesInScript,
} from '@/utils/k6ScriptStages';

interface K6StagesVisualEditorProps {
  script: string;
  onChange: (script: string) => void;
  showStageList?: boolean;
}

export interface StageOverlayMarker {
  id: string;
  label: string;
  startSec: number;
  endSec?: number;
  outOfBounds?: boolean;
}

export interface MarkerUpdate {
  startSec: number;
  durationSec?: number;
}

type DragState =
  | {
      kind: 'stage';
      stageIdx: number;
      ceilingVu: number;
      scaleMaxTime: number;
      prevEndSec: number;
    }
  | {
      kind: 'marker-point';
      markerId: string;
      scaleMaxTime: number;
    }
  | {
      kind: 'marker-move';
      markerId: string;
      scaleMaxTime: number;
      durationSec: number;
      grabOffsetSec: number;
    }
  | {
      kind: 'marker-start';
      markerId: string;
      scaleMaxTime: number;
      origEndSec: number;
    }
  | {
      kind: 'marker-end';
      markerId: string;
      scaleMaxTime: number;
      origStartSec: number;
    };

const LOAD_PRESETS: Array<{ id: string; labelKey: string; stages: K6Stage[] }> = [
  {
    id: 'smoke',
    labelKey: 'combinedPresetSmoke',
    stages: [
      { duration: '5s', target: 2 },
      { duration: '20s', target: 2 },
      { duration: '5s', target: 0 },
    ],
  },
  {
    id: 'ramp',
    labelKey: 'combinedPresetRamp',
    stages: [
      { duration: '15s', target: 10 },
      { duration: '30s', target: 25 },
      { duration: '15s', target: 0 },
    ],
  },
  {
    id: 'spike',
    labelKey: 'combinedPresetSpike',
    stages: [
      { duration: '10s', target: 5 },
      { duration: '10s', target: 50 },
      { duration: '20s', target: 50 },
      { duration: '10s', target: 5 },
      { duration: '10s', target: 0 },
    ],
  },
  {
    id: 'stress',
    labelKey: 'combinedPresetStress',
    stages: [
      { duration: '20s', target: 20 },
      { duration: '40s', target: 50 },
      { duration: '40s', target: 100 },
      { duration: '20s', target: 0 },
    ],
  },
];

const MARKER_COLORS = ['#d97706', '#ea580c', '#db2777', '#0891b2', '#7c3aed'];

function formatSeconds(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  if (remainingSeconds === 0) return `${minutes}m`;
  return `${minutes}m ${remainingSeconds}s`;
}

function formatDurationToken(seconds: number): string {
  const clamped = Math.max(5, Math.round(seconds));
  if (clamped >= 60 && clamped % 60 === 0) return `${clamped / 60}m`;
  return `${clamped}s`;
}

function parseDurationToSeconds(duration: string): number {
  let seconds = 0;
  const minutes = duration.match(/(\d+)m/);
  const secs = duration.match(/(\d+)s/);
  if (minutes) seconds += parseInt(minutes[1], 10) * 60;
  if (secs) seconds += parseInt(secs[1], 10);
  return seconds || 60;
}

const CHART = {
  width: 480,
  height: 184,
  left: 46,
  right: 18,
  top: 26,
  bottom: 30,
};

function generateSvgPaths(stages: K6Stage[], overrideMaxVu?: number, overrideMaxTime?: number) {
  if (stages.length === 0) {
    return { linePath: '', areaPath: '', points: [], maxVu: 0, maxTime: 0, yScaleMax: 1, xScaleMax: 1 };
  }

  const points: { x: number; y: number; vu: number; time: number; durationSec: number; label: string }[] = [];
  let currentTime = 0;
  let maxVu = 0;

  points.push({
    x: CHART.left,
    y: CHART.height - CHART.bottom,
    vu: 0,
    time: 0,
    durationSec: 0,
    label: 'Start',
  });

  stages.forEach((stage, index) => {
    const durationSec = parseDurationToSeconds(stage.duration);
    currentTime += durationSec;
    maxVu = Math.max(maxVu, stage.target);
    points.push({
      x: 0,
      y: 0,
      vu: stage.target,
      time: currentTime,
      durationSec,
      label: `Stage ${index + 1}`,
    });
  });

  const maxTime = Math.max(currentTime, 1);
  const xScaleMax = Math.max(overrideMaxTime ?? maxTime, maxTime, 1);
  const yScaleMax = Math.max(overrideMaxVu ?? maxVu, maxVu, 1);
  const plotWidth = CHART.width - CHART.left - CHART.right;
  const plotHeight = CHART.height - CHART.top - CHART.bottom;

  points.forEach((point, index) => {
    if (index === 0) return;
    point.x = CHART.left + (point.time / xScaleMax) * plotWidth;
    point.y = CHART.top + plotHeight - (point.vu / yScaleMax) * plotHeight;
  });

  let linePath = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length; i++) {
    linePath += ` L ${points[i].x} ${points[i].y}`;
  }

  const baselineY = CHART.height - CHART.bottom;
  const areaPath = `${linePath} L ${points[points.length - 1].x} ${baselineY} L ${points[0].x} ${baselineY} Z`;
  return { linePath, areaPath, points, maxVu, maxTime, yScaleMax, xScaleMax };
}

export default function K6StagesVisualEditor({ script, onChange, showStageList = false }: K6StagesVisualEditorProps) {
  const stages = useMemo(() => parseStagesFromScript(script), [script]);
  return (
    <LoadStageGraph
      stages={stages}
      showStageList={showStageList}
      onChange={next => onChange(updateStagesInScript(script, next))}
    />
  );
}

export function LoadStageGraph({
  stages,
  onChange: handleUpdateStages,
  showStageList = true,
  showPresets = false,
  markers = [],
  onMarkerChange,
}: {
  stages: K6Stage[];
  onChange: (next: K6Stage[]) => void;
  showStageList?: boolean;
  showPresets?: boolean;
  markers?: StageOverlayMarker[];
  onMarkerChange?: (id: string, next: MarkerUpdate) => void;
}) {
  const { t } = usePreferences();
  const [hoveredPoint, setHoveredPoint] = useState<number | null>(null);
  const [hoveredMarker, setHoveredMarker] = useState<string | null>(null);
  const [activeDrag, setActiveDrag] = useState<DragState | null>(null);
  const chartRef = useRef<SVGSVGElement>(null);

  const overrideMaxVu = activeDrag?.kind === 'stage' ? activeDrag.ceilingVu : undefined;
  const overrideMaxTime = activeDrag ? activeDrag.scaleMaxTime : undefined;

  const { linePath, areaPath, points, maxVu, maxTime, yScaleMax, xScaleMax } = useMemo(
    () => generateSvgPaths(stages, overrideMaxVu, overrideMaxTime),
    [stages, overrideMaxVu, overrideMaxTime],
  );

  const pointerToChartCoords = useCallback(
    (clientX: number, clientY: number, scaleTime: number, scaleVu: number) => {
      const rect = chartRef.current?.getBoundingClientRect();
      if (!rect || rect.width === 0 || rect.height === 0) return null;
      const svgX = ((clientX - rect.left) / rect.width) * CHART.width;
      const svgY = ((clientY - rect.top) / rect.height) * CHART.height;
      const plotWidth = CHART.width - CHART.left - CHART.right;
      const plotHeight = CHART.height - CHART.top - CHART.bottom;
      const ratioX = (svgX - CHART.left) / plotWidth;
      const ratioY = 1 - (svgY - CHART.top) / plotHeight;
      return {
        sec: ratioX * scaleTime,
        vu: ratioY * scaleVu,
      };
    },
    [],
  );

  const updateDragFromClientPos = useCallback(
    (clientX: number, clientY: number) => {
      if (!activeDrag) return;

      if (activeDrag.kind === 'stage') {
        const coords = pointerToChartCoords(
          clientX,
          clientY,
          activeDrag.scaleMaxTime,
          activeDrag.ceilingVu,
        );
        if (!coords) return;

        const newTarget = Math.max(0, Math.min(10000, Math.round(coords.vu)));
        const minDuration = 5;
        const maxAllowedSec = Math.max(activeDrag.prevEndSec + minDuration, activeDrag.scaleMaxTime * 1.5);
        const clampedSec = Math.max(activeDrag.prevEndSec + minDuration, Math.min(maxAllowedSec, coords.sec));
        const newDurationSec = Math.max(minDuration, Math.round(clampedSec - activeDrag.prevEndSec));

        const newStages = [...stages];
        newStages[activeDrag.stageIdx] = {
          duration: formatDurationToken(newDurationSec),
          target: newTarget,
        };
        handleUpdateStages(newStages);
        return;
      }

      if (!onMarkerChange) return;
      const coords = pointerToChartCoords(clientX, clientY, activeDrag.scaleMaxTime, 1);
      if (!coords) return;

      if (activeDrag.kind === 'marker-point') {
        const upper = Math.max(0, activeDrag.scaleMaxTime - 1);
        const startSec = Math.max(0, Math.min(upper, Math.round(coords.sec)));
        onMarkerChange(activeDrag.markerId, { startSec });
      } else if (activeDrag.kind === 'marker-move') {
        const maxStart = Math.max(0, activeDrag.scaleMaxTime - activeDrag.durationSec);
        const startSec = Math.max(
          0,
          Math.min(maxStart, Math.round(coords.sec - activeDrag.grabOffsetSec)),
        );
        onMarkerChange(activeDrag.markerId, {
          startSec,
          durationSec: activeDrag.durationSec,
        });
      } else if (activeDrag.kind === 'marker-start') {
        const startSec = Math.max(0, Math.min(activeDrag.origEndSec - 1, Math.round(coords.sec)));
        const durationSec = Math.max(1, activeDrag.origEndSec - startSec);
        onMarkerChange(activeDrag.markerId, { startSec, durationSec });
      } else if (activeDrag.kind === 'marker-end') {
        const upperEnd = Math.max(activeDrag.origStartSec + 1, activeDrag.scaleMaxTime);
        const endSec = Math.max(activeDrag.origStartSec + 1, Math.min(upperEnd, Math.round(coords.sec)));
        const durationSec = Math.max(1, endSec - activeDrag.origStartSec);
        onMarkerChange(activeDrag.markerId, {
          startSec: activeDrag.origStartSec,
          durationSec,
        });
      }
    },
    [activeDrag, handleUpdateStages, onMarkerChange, pointerToChartCoords, stages],
  );

  const handlePointerMove = useCallback(
    (event: React.PointerEvent<SVGSVGElement>) => {
      updateDragFromClientPos(event.clientX, event.clientY);
    },
    [updateDragFromClientPos],
  );

  const endDrag = useCallback(() => {
    setActiveDrag(null);
  }, []);

  useEffect(() => {
    if (!activeDrag) return;
    const onMove = (event: PointerEvent) => updateDragFromClientPos(event.clientX, event.clientY);
    const onUp = () => setActiveDrag(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [activeDrag, updateDragFromClientPos]);

  if (stages.length === 0) return null;

  const plotWidth = CHART.width - CHART.left - CHART.right;
  const plotHeight = CHART.height - CHART.top - CHART.bottom;
  const baselineY = CHART.height - CHART.bottom;
  const midVu = Math.round(yScaleMax / 2);
  const midTime = Math.round(xScaleMax / 2);

  const activeMarkerInfo =
    (activeDrag && activeDrag.kind !== 'stage'
      ? markers.find(m => m.id === activeDrag.markerId)
      : undefined) ||
    (hoveredMarker ? markers.find(m => m.id === hoveredMarker) : undefined);

  const activeStagePoint =
    activeDrag?.kind === 'stage'
      ? points[activeDrag.stageIdx + 1]
      : hoveredPoint !== null
        ? points[hoveredPoint]
        : undefined;

  return (
    <div className="space-y-3 flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity className="w-4 h-4 shrink-0" style={{ color: 'var(--wiz-accent, #a855f7)' }} aria-hidden="true" />
          <h4 className="text-sm font-semibold" style={{ color: 'var(--wiz-text, #f1f5f9)' }}>
            {t('visualStagesTitle')}
          </h4>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span
            className="rounded-full border px-2.5 py-0.5 font-medium"
            style={{
              background: 'var(--wiz-field, #0b1220)',
              borderColor: 'var(--wiz-border, #334155)',
              color: 'var(--wiz-text, #f1f5f9)',
            }}
          >
            {maxVu} VUs max · {formatSeconds(maxTime)}
          </span>
        </div>
      </div>

      {showPresets && (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('combinedLoadPresets')}>
          <span className="text-xs font-medium mr-1" style={{ color: 'var(--wiz-muted, #94a3b8)' }}>
            {t('combinedLoadPresets')}:
          </span>
          {LOAD_PRESETS.map(preset => (
            <button
              key={preset.id}
              type="button"
              onClick={() => handleUpdateStages(preset.stages.map(s => ({ ...s })))}
              className="rounded-lg border px-2.5 py-1 text-xs font-medium transition cursor-pointer"
              style={{
                background: 'var(--wiz-field, #0b1220)',
                borderColor: 'var(--wiz-border, #475569)',
                color: 'var(--wiz-text, #f1f5f9)',
              }}
            >
              {t(preset.labelKey)}
            </button>
          ))}
        </div>
      )}

      <div
        className="rounded-2xl border p-3 relative overflow-hidden"
        style={{
          background: 'var(--wiz-field, #0b1220)',
          borderColor: 'var(--wiz-border, #334155)',
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
          <span className="text-xs flex items-center gap-1.5" style={{ color: 'var(--wiz-muted, #94a3b8)' }}>
            <GripHorizontal className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            {activeMarkerInfo ? (
              <strong style={{ color: 'var(--wiz-warning, #d97706)' }}>
                {activeMarkerInfo.label}:{' '}
                {activeMarkerInfo.endSec != null
                  ? `${activeMarkerInfo.startSec}s → ${activeMarkerInfo.endSec}s (${activeMarkerInfo.endSec - activeMarkerInfo.startSec}s)`
                  : `@ ${activeMarkerInfo.startSec}s`}
              </strong>
            ) : activeStagePoint ? (
              <span>
                {activeStagePoint.label}:{' '}
                <strong style={{ color: 'var(--wiz-accent, #a855f7)' }}>
                  {activeStagePoint.vu} VUs
                </strong>{' '}
                · {formatSeconds(activeStagePoint.durationSec)} (@ {formatSeconds(activeStagePoint.time)})
              </span>
            ) : (
              t(markers.length > 0 && onMarkerChange ? 'combinedGraphDragHint' : 'combinedStageDragHint')
            )}
          </span>
          {markers.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {markers.map((m, idx) => {
                const color = m.outOfBounds ? '#dc2626' : MARKER_COLORS[idx % MARKER_COLORS.length];
                return (
                  <span
                    key={m.id}
                    className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold"
                    style={{
                      borderColor: color,
                      color: 'var(--wiz-text, #f1f5f9)',
                      background: 'var(--wiz-panel, #162032)',
                    }}
                  >
                    <span
                      className="inline-block w-2 h-2 rounded-full"
                      style={{ background: color }}
                      aria-hidden="true"
                    />
                    {m.label}:{' '}
                    {m.endSec != null ? `${m.startSec}s–${m.endSec}s` : `${m.startSec}s`}
                  </span>
                );
              })}
            </div>
          )}
        </div>

        <svg
          ref={chartRef}
          viewBox={`0 0 ${CHART.width} ${CHART.height}`}
          className="w-full h-auto touch-none select-none"
          role="img"
          aria-label={t('visualStagesTitle')}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <defs>
            <linearGradient id="k6ChartGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--wiz-accent, #7c3aed)" stopOpacity="0.28" />
              <stop offset="100%" stopColor="var(--wiz-accent, #7c3aed)" stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {/* Horizontal gridlines */}
          {[0, 0.5, 1].map(ratio => {
            const y = CHART.top + plotHeight * ratio;
            return (
              <line
                key={ratio}
                x1={CHART.left}
                y1={y}
                x2={CHART.width - CHART.right}
                y2={y}
                stroke="var(--wiz-border, #334155)"
                strokeOpacity="0.35"
                strokeDasharray={ratio === 1 ? undefined : '3 3'}
                strokeWidth="1"
              />
            );
          })}

          {/* Vertical axis line */}
          <line
            x1={CHART.left}
            y1={CHART.top}
            x2={CHART.left}
            y2={baselineY}
            stroke="var(--wiz-border, #334155)"
            strokeOpacity="0.5"
            strokeWidth="1"
          />

          {/* Y-axis VU labels */}
          <text x={CHART.left - 8} y={CHART.top + 4} textAnchor="end" fontSize="10" fill="var(--wiz-muted, #94a3b8)">
            {yScaleMax}
          </text>
          <text x={CHART.left - 8} y={CHART.top + plotHeight / 2 + 4} textAnchor="end" fontSize="10" fill="var(--wiz-muted, #94a3b8)">
            {midVu}
          </text>
          <text x={CHART.left - 8} y={baselineY + 3} textAnchor="end" fontSize="10" fill="var(--wiz-muted, #94a3b8)">
            0
          </text>

          {/* X-axis time labels */}
          <text x={CHART.left} y={CHART.height - 8} textAnchor="start" fontSize="10" fill="var(--wiz-muted, #94a3b8)">
            0s
          </text>
          {xScaleMax > 2 && (
            <text x={CHART.left + plotWidth / 2} y={CHART.height - 8} textAnchor="middle" fontSize="10" fill="var(--wiz-muted, #94a3b8)">
              {formatSeconds(midTime)}
            </text>
          )}
          <text x={CHART.width - CHART.right} y={CHART.height - 8} textAnchor="end" fontSize="10" fill="var(--wiz-muted, #94a3b8)">
            {formatSeconds(xScaleMax)}
          </text>

          {/* Load curve (drawn underneath interactive chaos handles & stage dots) */}
          {areaPath && <path d={areaPath} fill="url(#k6ChartGradient)" pointerEvents="none" />}
          {linePath && (
            <path
              d={linePath}
              fill="none"
              stroke="var(--wiz-accent, #7c3aed)"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              pointerEvents="none"
            />
          )}

          {/* Interactive Chaos Overlay Markers (windows first, then point markers on top so thin lines are never hidden) */}
          {[...markers.map((marker, idx) => ({ marker, idx }))].sort((a, b) => {
            const aPoint = a.marker.endSec == null ? 1 : 0;
            const bPoint = b.marker.endSec == null ? 1 : 0;
            return aPoint - bPoint;
          }).map(({ marker, idx }) => {
            const clampedStart = Math.min(xScaleMax, Math.max(0, marker.startSec));
            const x1 = CHART.left + (clampedStart / xScaleMax) * plotWidth;
            const color = marker.outOfBounds ? '#dc2626' : MARKER_COLORS[idx % MARKER_COLORS.length];
            const isHighlighted =
              hoveredMarker === marker.id ||
              (activeDrag && activeDrag.kind !== 'stage' && activeDrag.markerId === marker.id);
            const interactive = Boolean(onMarkerChange);
            const labelY = CHART.top + 13 + (idx % 3) * 14;

            if (marker.endSec != null && marker.endSec > marker.startSec) {
              const clampedEnd = Math.min(xScaleMax, Math.max(clampedStart, marker.endSec));
              const x2 = CHART.left + (clampedEnd / xScaleMax) * plotWidth;
              const width = Math.max(10, x2 - x1);
              const durationSec = Math.max(1, marker.endSec - marker.startSec);

              return (
                <g
                  key={marker.id}
                  data-marker-id={marker.id}
                  onMouseEnter={() => setHoveredMarker(marker.id)}
                  onMouseLeave={() => setHoveredMarker(curr => (curr === marker.id ? null : curr))}
                >
                  {/* Draggable window body */}
                  <rect
                    x={x1}
                    y={CHART.top}
                    width={width}
                    height={plotHeight}
                    rx="4"
                    fill={color}
                    fillOpacity={isHighlighted ? 0.28 : 0.16}
                    stroke={color}
                    strokeOpacity={isHighlighted ? 0.95 : 0.65}
                    strokeDasharray="4 2"
                    strokeWidth={isHighlighted ? 2 : 1.25}
                    className={interactive ? 'cursor-grab active:cursor-grabbing' : undefined}
                    role={interactive ? 'slider' : undefined}
                    tabIndex={interactive ? 0 : undefined}
                    aria-label={`${marker.label} (${marker.startSec}s–${marker.endSec}s)`}
                    aria-valuemin={0}
                    aria-valuemax={Math.max(0, maxTime - durationSec)}
                    aria-valuenow={marker.startSec}
                    onKeyDown={e => {
                      if (!onMarkerChange) return;
                      const step = e.shiftKey ? 5 : 1;
                      if (e.key === 'ArrowLeft') {
                        e.preventDefault();
                        onMarkerChange(marker.id, { startSec: Math.max(0, marker.startSec - step), durationSec });
                      } else if (e.key === 'ArrowRight') {
                        e.preventDefault();
                        const maxStart = Math.max(0, maxTime - durationSec);
                        onMarkerChange(marker.id, { startSec: Math.min(maxStart, marker.startSec + step), durationSec });
                      }
                    }}
                    onPointerDown={event => {
                      if (!interactive) return;
                      event.preventDefault();
                      event.stopPropagation();
                      try { chartRef.current?.setPointerCapture(event.pointerId); } catch {}
                      const coords = pointerToChartCoords(event.clientX, event.clientY, xScaleMax, 1);
                      const grabOffsetSec = coords ? coords.sec - marker.startSec : durationSec / 2;
                      setActiveDrag({
                        kind: 'marker-move',
                        markerId: marker.id,
                        scaleMaxTime: xScaleMax,
                        durationSec,
                        grabOffsetSec,
                      });
                    }}
                  />

                  {/* Left resize handle */}
                  {interactive && (
                    <g>
                      <line
                        x1={x1}
                        y1={CHART.top + plotHeight / 2 - 10}
                        x2={x1}
                        y2={CHART.top + plotHeight / 2 + 10}
                        stroke={color}
                        strokeWidth="3.5"
                        strokeLinecap="round"
                        pointerEvents="none"
                      />
                      <rect
                        x={x1 - 6}
                        y={CHART.top}
                        width={12}
                        height={plotHeight}
                        fill="transparent"
                        className="cursor-ew-resize"
                        data-marker-handle={`${marker.id}-start`}
                        onPointerDown={event => {
                          event.preventDefault();
                          event.stopPropagation();
                          try { chartRef.current?.setPointerCapture(event.pointerId); } catch {}
                          setActiveDrag({
                            kind: 'marker-start',
                            markerId: marker.id,
                            scaleMaxTime: xScaleMax,
                            origEndSec: marker.endSec!,
                          });
                        }}
                      />
                    </g>
                  )}

                  {/* Right resize handle */}
                  {interactive && (
                    <g>
                      <line
                        x1={x1 + width}
                        y1={CHART.top + plotHeight / 2 - 10}
                        x2={x1 + width}
                        y2={CHART.top + plotHeight / 2 + 10}
                        stroke={color}
                        strokeWidth="3.5"
                        strokeLinecap="round"
                        pointerEvents="none"
                      />
                      <rect
                        x={x1 + width - 6}
                        y={CHART.top}
                        width={12}
                        height={plotHeight}
                        fill="transparent"
                        className="cursor-ew-resize"
                        data-marker-handle={`${marker.id}-end`}
                        onPointerDown={event => {
                          event.preventDefault();
                          event.stopPropagation();
                          try { chartRef.current?.setPointerCapture(event.pointerId); } catch {}
                          setActiveDrag({
                            kind: 'marker-end',
                            markerId: marker.id,
                            scaleMaxTime: xScaleMax,
                            origStartSec: marker.startSec,
                          });
                        }}
                      />
                    </g>
                  )}

                  <text
                    x={Math.min(CHART.width - CHART.right - 4, x1 + 6)}
                    y={labelY}
                    fontSize="9.5"
                    fontWeight="700"
                    fill={color}
                    pointerEvents="none"
                  >
                    {marker.label}
                  </text>
                </g>
              );
            }

            // Point marker (e.g. Pod kill)
            return (
              <g
                key={marker.id}
                data-marker-id={marker.id}
                onMouseEnter={() => setHoveredMarker(marker.id)}
                onMouseLeave={() => setHoveredMarker(curr => (curr === marker.id ? null : curr))}
              >
                <line
                  x1={x1}
                  y1={CHART.top}
                  x2={x1}
                  y2={baselineY}
                  stroke={color}
                  strokeWidth={isHighlighted ? 2.5 : 1.75}
                  strokeDasharray="4 3"
                  pointerEvents="none"
                />
                <circle
                  cx={x1}
                  cy={CHART.top}
                  r={isHighlighted ? 7 : 5.5}
                  fill={color}
                  stroke="var(--wiz-field, #0b1220)"
                  strokeWidth="2"
                  pointerEvents="none"
                />
                <text
                  x={x1 > CHART.width - 105 ? x1 - 10 : x1 + 10}
                  y={CHART.top - 5}
                  textAnchor={x1 > CHART.width - 105 ? 'end' : 'start'}
                  fontSize="9.5"
                  fontWeight="700"
                  fill={color}
                  pointerEvents="none"
                >
                  {marker.label}
                </text>
                {interactive && (
                  <rect
                    x={x1 - 10}
                    y={CHART.top - 12}
                    width={20}
                    height={plotHeight + 16}
                    fill="transparent"
                    className="cursor-ew-resize"
                    role="slider"
                    tabIndex={0}
                    aria-label={`${marker.label} (${marker.startSec}s)`}
                    aria-valuemin={0}
                    aria-valuemax={Math.max(0, maxTime - 1)}
                    aria-valuenow={marker.startSec}
                    data-marker-handle={`${marker.id}-point`}
                    onKeyDown={e => {
                      if (!onMarkerChange) return;
                      const step = e.shiftKey ? 5 : 1;
                      if (e.key === 'ArrowLeft') {
                        e.preventDefault();
                        onMarkerChange(marker.id, { startSec: Math.max(0, marker.startSec - step) });
                      } else if (e.key === 'ArrowRight') {
                        e.preventDefault();
                        onMarkerChange(marker.id, {
                          startSec: Math.min(Math.max(0, maxTime - 1), marker.startSec + step),
                        });
                      }
                    }}
                    onPointerDown={event => {
                      event.preventDefault();
                      event.stopPropagation();
                      try { chartRef.current?.setPointerCapture(event.pointerId); } catch {}
                      setActiveDrag({
                        kind: 'marker-point',
                        markerId: marker.id,
                        scaleMaxTime: xScaleMax,
                      });
                    }}
                  />
                )}
              </g>
            );
          })}

          {/* Interactive Load Stage Points (always on top so every point is easy to grab!) */}
          {points.map((point, idx) => {
            const isDraggingThis = activeDrag?.kind === 'stage' && activeDrag.stageIdx === idx - 1;
            const isHovered = hoveredPoint === idx || isDraggingThis;
            return (
              <g key={idx}>
                <circle
                  cx={point.x}
                  cy={point.y}
                  r={isHovered ? 6.5 : 4.5}
                  fill={idx === 0 ? 'var(--wiz-muted, #94a3b8)' : 'var(--wiz-accent, #7c3aed)'}
                  stroke="var(--wiz-field, #0b1220)"
                  strokeWidth="2"
                  pointerEvents="none"
                />
                {idx > 0 && (
                  <circle
                    cx={point.x}
                    cy={point.y}
                    r="14"
                    fill="transparent"
                    className="cursor-grab active:cursor-grabbing"
                    role="slider"
                    tabIndex={0}
                    data-stage-handle={idx - 1}
                    aria-label={`${point.label}: ${point.vu} VUs, ${formatSeconds(point.durationSec)}`}
                    aria-valuemin={0}
                    aria-valuemax={10000}
                    aria-valuenow={point.vu}
                    onMouseEnter={() => setHoveredPoint(idx)}
                    onMouseLeave={() => !activeDrag && setHoveredPoint(null)}
                    onKeyDown={e => {
                      const stageIdx = idx - 1;
                      const stepVu = e.shiftKey ? 10 : 1;
                      const stepSec = e.shiftKey ? 15 : 5;
                      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                        e.preventDefault();
                        const delta = e.key === 'ArrowUp' ? stepVu : -stepVu;
                        const next = [...stages];
                        next[stageIdx] = {
                          ...next[stageIdx],
                          target: Math.max(0, Math.min(10000, next[stageIdx].target + delta)),
                        };
                        handleUpdateStages(next);
                      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                        e.preventDefault();
                        const delta = e.key === 'ArrowRight' ? stepSec : -stepSec;
                        const next = [...stages];
                        next[stageIdx] = {
                          ...next[stageIdx],
                          duration: formatDurationToken(
                            Math.max(5, parseDurationToSeconds(next[stageIdx].duration) + delta),
                          ),
                        };
                        handleUpdateStages(next);
                      }
                    }}
                    onPointerDown={event => {
                      event.preventDefault();
                      event.stopPropagation();
                      try { chartRef.current?.setPointerCapture(event.pointerId); } catch {}
                      const stageIdx = idx - 1;
                      const prevEndSec = points[stageIdx]?.time ?? 0;
                      setActiveDrag({
                        kind: 'stage',
                        stageIdx,
                        ceilingVu: Math.max(Math.ceil(maxVu * 1.35), 20),
                        scaleMaxTime: Math.max(maxTime, 1),
                        prevEndSec,
                      });
                      setHoveredPoint(idx);
                    }}
                  />
                )}
              </g>
            );
          })}
        </svg>
      </div>

      {showStageList && (
        <div className="space-y-2">
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {stages.map((stage, idx) => (
              <div
                key={idx}
                className="flex items-end gap-2 rounded-xl border p-2.5"
                style={{
                  background: 'var(--wiz-field, #0b1220)',
                  borderColor:
                    activeDrag?.kind === 'stage' && activeDrag.stageIdx === idx
                      ? 'var(--wiz-accent, #7c3aed)'
                      : 'var(--wiz-border, #334155)',
                }}
              >
                <div className="flex-1 grid grid-cols-2 gap-2">
                  <label className="block">
                    <span
                      className="block text-xs font-medium mb-1"
                      style={{ color: 'var(--wiz-muted, #94a3b8)' }}
                    >
                      {t('duration')}
                    </span>
                    <input
                      type="text"
                      aria-label={t('duration')}
                      required
                      value={stage.duration}
                      onChange={e => {
                        const newStages = [...stages];
                        newStages[idx] = { ...newStages[idx], duration: e.target.value };
                        handleUpdateStages(newStages);
                      }}
                      className="w-full rounded-lg border px-2 py-1.5 text-xs font-mono"
                      placeholder="30s"
                    />
                  </label>
                  <label className="block">
                    <span
                      className="block text-xs font-medium mb-1"
                      style={{ color: 'var(--wiz-muted, #94a3b8)' }}
                    >
                      {t('targetVUs')}
                    </span>
                    <input
                      type="number"
                      aria-label={t('targetVUs')}
                      min={0}
                      required
                      value={stage.target}
                      onChange={e => {
                        const newStages = [...stages];
                        newStages[idx] = {
                          ...newStages[idx],
                          target: parseInt(e.target.value, 10) || 0,
                        };
                        handleUpdateStages(newStages);
                      }}
                      className="w-full rounded-lg border px-2 py-1.5 text-xs"
                      placeholder="10"
                    />
                  </label>
                </div>
                <button
                  type="button"
                  disabled={stages.length === 1}
                  aria-label={t('delete')}
                  onClick={() => handleUpdateStages(stages.filter((_, i) => i !== idx))}
                  className="p-2 rounded-lg transition cursor-pointer disabled:opacity-40"
                  style={{ color: 'var(--wiz-muted, #94a3b8)' }}
                >
                  <Trash2 className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              const lastStage = stages[stages.length - 1];
              const newStage = lastStage
                ? { duration: lastStage.duration, target: lastStage.target }
                : { duration: '30s', target: 10 };
              handleUpdateStages([...stages, newStage]);
            }}
            className="w-full py-2 border border-dashed rounded-xl text-xs font-semibold transition flex items-center justify-center gap-2 cursor-pointer"
            style={{
              borderColor: 'var(--wiz-border, #475569)',
              color: 'var(--wiz-accent, #a855f7)',
            }}
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>{t('addStage')}</span>
          </button>
        </div>
      )}
    </div>
  );
}
