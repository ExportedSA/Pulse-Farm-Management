import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as turf from "@turf/turf";
import {
  AlertTriangle, ArrowDown, ArrowUp, Circle as CircleIcon, CloudOff, Download, Eye, EyeOff, Layers, Lock, MapPin, Merge, Minus, PanelLeftClose, Pencil, Plus,
  Construction, Redo2, Ruler, Save, Scissors, Search, Spline, Square, Tag, Tractor, Trash2, Undo2, Unlock, Upload, X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useFarm } from "@/lib/farm-context";
import { openNewRecord } from "@/components/records/RecordFab";
import { currentSeason, previousSeasons } from "@/components/records/SeasonPanel";
import { recordTypeDef } from "@/lib/records";
import {
  BASEMAPS, FARM_MAP_KEY, FENCE_TYPES, LAYER_RECORD_TYPES, defaultBasemap, download, farmMap, readMapFile, toKml, toKmz,
  type BoundaryVersion, type ImportItem, type MapFile, type MapLayer, type MapState, applyFields, matchPaddocks,
  WORKS_KEY, worksApi, type WorksPreview, dashboardApi, type DashboardLayer,
} from "@/lib/farm-map";
import { DASHBOARD_LAYERS, DashboardLegend, dashboardOverlays } from "@/components/farm-map/DashboardPanels";
import {
  FarmMapCanvas, type DrawShape, type Drawn, type Focus, type Measurement, type Mode, type Overlay, type RecordShape, type Selection,
} from "@/components/farm-map/FarmMapCanvas";
import {
  AreaBreakdownPanel, ExclusionEditor, ExclusionStart, ExclusionsSection, NewPlanForm, PlanEditor, PlansSection,
  exclusionOverlays, exclusionPreview, planOverlays, type ExclusionDraft,
} from "@/components/farm-map/PlanningPanels";
import type { RatePlan } from "@/lib/farm-map";
import { JobsSection, NewJobForm, jobOverlays, JOBS_KEY, type JobDraft } from "@/components/farm-map/JobPanels";
import { JobPanel, NewSprayForm, RestrictionWarning, restrictionOverlays } from "@/components/farm-map/SprayPanels";
import { NewWorkForm, footprintOverlays, runPreview } from "@/components/farm-map/WorkPanels";
import { useApplicationOutbox } from "@/lib/application-outbox";
import { HazardForm, HazardPanel, HazardsSection, hazardOverlays } from "@/components/farm-map/SafetyPanels";
import { POI_TYPES, poiType, safety } from "@/lib/safety";
import { FreshwaterFields, cleanFreshwater, freshwaterChoices, type FreshwaterValue } from "@/components/farm-plan/FreshwaterFields";
import { FRESHWATER_LAYER, freshwaterType, STOCK_EXCLUDED, STREAM_FLOW, CROSSING_TYPES } from "@shared/farm-plan";
import { ACTIVITY_LABELS, WORK_ACTIVITIES, jobsApi, type Activity, type Job, type JobSummary } from "@/lib/jobs";
import { farmBounds, isView, lastViewKey, startView, type View } from "@/components/farm-map/startView";
import { OfflineMapButton, offlineBasemap, useOnline } from "@/components/farm-map/OfflineMap";
import { AssetMenu, AssetPanel, EquipmentPanel, MachinePicker, equipmentOverlays } from "@/components/farm-map/AssetPanels";
import { ASSET_TYPES, assetType as assetTypeOf } from "@shared/map-assets";
import { MobPanel, MobsList, PaddockGrazing, mobOverlays, paddockAt } from "@/components/farm-map/MobPanels";
import { MOBS_KEY, mobApi } from "@/lib/mob-moves";
import { WorksList, WorksPanel, WorksPlanForm, newWorksDraft, worksOverlays, worksPreviewOverlays, type WorksDraft } from "@/components/farm-map/WorksPanels";

const DRAFT_KEY = "pulse-farm-map-draft";
const JOB_DRAFT_KEY = "pulse-farm-map-job-draft";
const PREFS_KEY = "pulse-farm-map-prefs";

// forPaddockId: the outline for a paddock that has none yet
// layerKey: the layer the drawing tool was opened for (farm boundary, fence lines)
type Pending = Drawn & { target: "paddock" | "feature" | "hazard"; forPaddockId?: string; layerKey?: string; assetType?: string };
type DrawTarget = "paddock" | "feature" | "exclusion" | "zone" | "job" | "run" | "hazard" | "equipment" | "works";
// The shape each kind of asset starts with (a trough is a point, a water line a line)
const ASSET_SHAPE: Record<string, DrawShape> = { point: "Marker", line: "Line", polygon: "Polygon" };
interface EditSession { target: Selection; original: GeoJSON.Geometry; originalRadius: number | null; history: { g: GeoJSON.Geometry; r: number | null }[]; index: number }
type SaveState = "saved" | "unsaved" | "saving" | "offline";

const readJson = <T,>(key: string): T | null => { try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; } };
const writeJson = (key: string, value: unknown) => { try { value == null ? localStorage.removeItem(key) : localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ } };

const fmtHa = (ha: number | null | undefined) => (ha == null ? "—" : `${ha >= 10 ? ha.toFixed(1) : ha.toFixed(2)} ha`);
const fmtM = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);

function seasonRange(season: string) {
  const start = Number(season.slice(0, 4));
  return { from: `${start}-06-01`, to: `${start + 1}-05-31` };
}

/**
 * The farm map: paddocks and layers drawn over aerial imagery, saved permanently
 */
export default function FarmMapPage() {
  const queryClient = useQueryClient();
  const { currentFarm } = useFarm();
  const canEdit = currentFarm?.role === "owner" || currentFarm?.role === "manager";
  const canRecord = !!currentFarm?.role && currentFarm.role !== "viewer";
  // Contractors record the work on jobs shared with them; only farm staff start jobs
  const canCreate = canRecord && currentFarm?.role !== "contractor";
  const isContractor = currentFarm?.role === "contractor";
  const canReportHazard = canEdit || currentFarm?.role === "worker";
  const { data: state, isLoading, error } = useQuery({ queryKey: FARM_MAP_KEY, queryFn: farmMap.state });

  // Per-person settings kept on this device: basemap and which layers are shown
  const prefs = useMemo(() => readJson<{ basemap?: string; visible?: Record<string, boolean>; labels?: boolean; layersHidden?: boolean }>(`${PREFS_KEY}:${currentFarm?.id}`) ?? {}, [currentFarm?.id]);
  // Everyone starts on the farm's best imagery (Google satellite when set up); a choice made on this device is kept
  const [basemap, setBasemap] = useState(() => (prefs.basemap && BASEMAPS.find(b => b.key === prefs.basemap)?.available ? prefs.basemap : defaultBasemap()));
  const [visible, setVisible] = useState<Record<string, boolean>>(prefs.visible ?? {});
  // With no signal the map shows the LINZ photos kept on this device (R1)
  const online = useOnline();
  const shownBasemap = offlineBasemap(basemap, online);
  useEffect(() => {
    if (!state) return;
    setVisible(v => Object.fromEntries(state.layers.map(l => [l.id, v[l.id] ?? l.visible])));
  }, [state]);
  // Names on points of interest and hazards
  const [showLabels, setShowLabels] = useState(prefs.labels ?? true);
  // The layers panel put away on a wide screen, for more map
  const [layersHidden, setLayersHidden] = useState(prefs.layersHidden ?? false);
  useEffect(() => { writeJson(`${PREFS_KEY}:${currentFarm?.id}`, { basemap, visible, labels: showLabels, layersHidden }); }, [basemap, visible, showLabels, layersHidden, currentFarm?.id]);

  const [season, setSeason] = useState(currentSeason);
  const [range, setRange] = useState(() => seasonRange(currentSeason()));
  useEffect(() => setRange(seasonRange(season)), [season]);

  const [selection, setSelection] = useState<Selection | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: "view" });
  const [pending, setPending] = useState<Pending | null>(null);
  const [edit, setEdit] = useState<EditSession | null>(null);
  const [editRevision, setEditRevision] = useState(0);
  const [measure, setMeasure] = useState<Measurement | null>(null);
  const [focus, setFocus] = useState<Focus | null>(null);
  const [mapView, setMapView] = useState<{ lat: number; lng: number; zoom: number } | null>(null);
  // Where this person last looked at this farm on this device: the map starts there while the farm
  // loads, and opens there when nothing has been drawn yet
  const lastView = useMemo(() => { const v = readJson<View>(lastViewKey(currentFarm?.id)); return isView(v) ? v : null; }, [currentFarm?.id]);
  useEffect(() => { if (currentFarm?.id && mapView) writeJson(lastViewKey(currentFarm.id), mapView); }, [mapView, currentFarm?.id]);
  const [attribution, setAttribution] = useState("");
  const [saveState, setSaveState] = useState<SaveState>(navigator.onLine ? "saved" : "offline");
  const [search, setSearch] = useState("");
  const [panel, setPanel] = useState<"left" | "right" | null>(null);
  const [drawTarget, setDrawTarget] = useState<DrawTarget>("paddock");
  // Farm assets (build guide M1): the kind being drawn, and choosing a machine to put on the map
  const [drawAsset, setDrawAsset] = useState<string | null>(null);
  const [pickMachine, setPickMachine] = useState(false);
  const [placingName, setPlacingName] = useState<string | null>(null);
  // A map file being imported (build guide M2), and the shapes shown on the map before saving
  const [importFile, setImportFile] = useState<MapFile | null>(null);
  const [importPreview, setImportPreview] = useState<ImportItem[]>([]);
  // Planned works (build guide M3): the line being planned, and the split it would make
  const [worksDraft, setWorksDraft] = useState<WorksDraft | null>(null);
  const [worksPreview, setWorksPreview] = useState<WorksPreview | null>(null);
  // Paddocks coloured by a value from the records (build guide M4); kept on this device
  const [colourBy, setColourBy] = useState<DashboardLayer | "">(() => (readJson<string>(`${PREFS_KEY}:colour`) as DashboardLayer | null) ?? "");
  useEffect(() => { writeJson(`${PREFS_KEY}:colour`, colourBy || null); }, [colourBy]);
  // Exclusions and rate plans
  const [exclusionStart, setExclusionStart] = useState(false);
  const [exclusionDraft, setExclusionDraft] = useState<ExclusionDraft | null>(null);
  const [preview, setPreview] = useState<GeoJSON.Geometry | null>(null);
  const [planId, setPlanId] = useState<string | null>(null);
  const [newPlan, setNewPlan] = useState(false);
  const [openPlan, setOpenPlan] = useState<RatePlan | undefined>();
  const [drawFor, setDrawFor] = useState<string | null>(null);
  // Fertiliser jobs: the one being set up, or the one open
  const [jobDraft, setJobDraft] = useState<JobDraft | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobDraftSaved, setJobDraftSaved] = useState<JobDraft | null>(() => readJson<JobDraft>(JOB_DRAFT_KEY));
  // Kept while the job is being set up; cleared once it's saved or cancelled
  const hadJobDraft = useRef(false);
  useEffect(() => {
    if (jobDraft) { writeJson(JOB_DRAFT_KEY, jobDraft); hadJobDraft.current = true; }
    else if (hadJobDraft.current) { writeJson(JOB_DRAFT_KEY, null); setJobDraftSaved(null); hadJobDraft.current = false; }
  }, [jobDraft]);
  const outbox = useApplicationOutbox(() => { queryClient.invalidateQueries({ queryKey: JOBS_KEY }); toast.success("Saved work uploaded"); });
  const [openJob, setOpenJob] = useState<Job | undefined>();

  const dirty = !!pending || (!!edit && edit.index > 0);
  useEffect(() => {
    const online = () => setSaveState(dirty ? "unsaved" : "saved");
    const offline = () => setSaveState("offline");
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    return () => { window.removeEventListener("online", online); window.removeEventListener("offline", offline); };
  }, [dirty]);
  useEffect(() => {
    if (saveState !== "saving" && saveState !== "offline") setSaveState(dirty ? "unsaved" : "saved");
  }, [dirty]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // Unsaved drawing is kept on this device, so a closed tab or flat battery doesn't lose it
  useEffect(() => {
    if (pending) writeJson(DRAFT_KEY, { kind: "pending", pending, at: new Date().toISOString() });
    else if (edit && edit.index > 0) writeJson(DRAFT_KEY, { kind: "edit", target: edit.target, geometry: edit.history[edit.index].g, radius: edit.history[edit.index].r, at: new Date().toISOString() });
    else writeJson(DRAFT_KEY, null);
  }, [pending, edit]);
  const [draft, setDraft] = useState(() => readJson<any>(DRAFT_KEY));

  // Activity records for the season, shown on their layers
  const recordTypes = Object.values(LAYER_RECORD_TYPES).flat().join(",");
  const { data: recordData } = useQuery<{ features: RecordShape[] }>({
    queryKey: ["/api/records", "map", recordTypes, range.from, range.to],
    queryFn: async () => {
      const res = await fetch(`/api/records/map?type=${recordTypes}&from=${new Date(range.from).toISOString()}&to=${new Date(`${range.to}T23:59:59`).toISOString()}`, { credentials: "include" });
      if (!res.ok) return { features: [] };
      return res.json();
    },
  });
  // Records made by a job are shown as the job, not twice
  const records = useMemo(() => (recordData?.features ?? []).filter((f: any) => !f.properties.applicationId)
    .map((f: any) => ({ id: f.id ?? f.properties.id, geometry: f.geometry, properties: f.properties })), [recordData]);
  const { data: works = [] } = useQuery({ queryKey: WORKS_KEY, queryFn: worksApi.list });
  // Mobs on the map (build guide A4): a badge dragged onto a paddock proposes the move until confirmed
  const { data: mobs = [] } = useQuery({ queryKey: MOBS_KEY, queryFn: mobApi.list });
  const [proposedMove, setProposedMove] = useState<{ mobId: string; toPastureId: string } | null>(null);
  const [dropRev, setDropRev] = useState(0);
  const { data: dashboard } = useQuery({
    queryKey: ["/api/farm-map/dashboard", colourBy, season],
    queryFn: () => dashboardApi.layer(colourBy as DashboardLayer, colourBy === "nitrogen" ? season : undefined),
    enabled: !!colourBy,
  });
  const { data: jobs = [] } = useQuery<JobSummary[]>({
    queryKey: [...JOBS_KEY, "map", range.from, range.to],
    queryFn: () => jobsApi.list({ from: range.from, to: range.to }),
  });

  // Exclusions (on their layer), the open plan's zones, gaps and overlaps, and the exclusion being set up
  const overlays = useMemo<Overlay[]>(() => {
    if (!state) return [];
    const out = [...(colourBy ? dashboardOverlays(state, dashboard) : []), ...hazardOverlays(state), ...equipmentOverlays(state, state.layers), ...exclusionOverlays(state), ...planOverlays(openPlan), ...(jobDraft ? [] : jobOverlays(jobs, state.layers)), ...restrictionOverlays(jobs, state.layers), ...footprintOverlays(openJob), ...runPreview(jobDraft),
      ...(openJob?.gps ? [{ key: "gps", geometry: openJob.gps.geometry, rank: 7, label: "GPS evidence", style: { color: "#111111", weight: 3, fillColor: "#111111", fillOpacity: 0.15 } }] : [])];
    for (const l of jobDraft?.lines ?? []) {
      const g = l.geometry ?? state.paddocks.find(p => p.id === l.pastureId)?.geometry;
      if (g) out.push({ key: `jobline-${l.key}`, geometry: g, rank: 8, style: { color: "#ffd43b", weight: 3, fillColor: "#ffd43b", fillOpacity: 0.35 } });
    }
    out.push(...worksOverlays(works), ...worksPreviewOverlays(worksDraft?.geometry ?? null, worksPreview,
      worksDraft?.newPaddockName ?? works.find(w => w.splitsPastureId === worksPreview?.split?.pastureId && w.status !== "done")?.newPaddockName ?? undefined));
    importPreview.forEach((i, n) => out.push({
      key: `import-${n}`, geometry: i.geometry, rank: 9, label: i.name ?? undefined,
      // In the colours it was drawn with (Google Maps or Google Earth), dashed until it's saved
      style: { color: i.style?.color ?? "#22b8cf", weight: i.style?.weight ?? 3, dashArray: "6 4", fillColor: i.style?.fillColor ?? i.style?.color ?? "#22b8cf", fillOpacity: i.style?.fillOpacity ?? 0.2 },
    }));
    out.push(...mobOverlays(state, mobs, canReportHazard, proposedMove));
    const draftShape = exclusionDraft ? (preview ?? exclusionPreview(state, exclusionDraft, 0) ?? exclusionDraft.geometry ?? null) : preview;
    if (draftShape) out.push({ key: "preview", geometry: draftShape, rank: 9, style: { color: "#e03131", weight: 2, dashArray: "6 4", fillColor: "#e03131", fillOpacity: 0.3 } });
    return out;
  }, [state, openPlan, exclusionDraft, preview, jobs, jobDraft, openJob, importPreview, works, worksDraft, worksPreview, colourBy, dashboard, mobs, proposedMove, dropRev, canReportHazard]);

  // A proposed mob move is dropped once that mob is no longer the one open
  useEffect(() => {
    if (proposedMove && !(selection?.type === "mob" && selection.id === proposedMove.mobId)) setProposedMove(null);
  }, [selection]); // eslint-disable-line react-hooks/exhaustive-deps

  // A link from the hazard register opens that hazard (?hazard=<id>), or starts placing it (&place=1)
  const linked = useRef(false);
  useEffect(() => {
    if (!state || linked.current) return;
    const params = new URLSearchParams(window.location.search);
    const id = params.get("hazard");
    const h = id ? state.hazards?.find(x => x.id === id) : undefined;
    if (!h) return;
    linked.current = true;
    framed.current = true;
    setSelection({ type: "hazard", id: h.id });
    setPanel("right");
    if (h.geometry) setFocus({ rev: Date.now(), bounds: turf.bbox(h.geometry.type === "Point" ? turf.buffer(turf.point((h.geometry as GeoJSON.Point).coordinates), 0.15) as any : h.geometry) as [number, number, number, number] });
    else if (params.get("place") === "1") startDraw("hazard", "Marker", h.id);
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  // The setup wizard links here to start drawing (?draw=boundary or ?draw=paddock), with a way
  // back to setup (&from=setup)
  const drawLinked = useRef(false);
  useEffect(() => {
    if (!state || drawLinked.current) return;
    drawLinked.current = true;
    const params = new URLSearchParams(window.location.search);
    const draw = params.get("draw");
    if (draw === "boundary") startDraw("feature", "Polygon", undefined, "boundary");
    else if (draw === "paddock") startDraw("paddock", "Polygon");
    if (params.get("from") === "setup") {
      toast("Setting up your farm", {
        description: draw === "paddock" ? "Draw each paddock, then go back to setup." : "Draw the boundary, then go back to setup.",
        duration: Infinity,
        action: { label: "Back to setup", onClick: () => window.location.assign("/app/setup") },
      });
    }
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  // Open on the farm the first time the map loads: everything drawn on it (not only paddocks), or
  // failing that the last place looked at, or a saved view
  const framed = useRef(false);
  useEffect(() => {
    if (!state || framed.current) return;
    framed.current = true;
    const start = startView(state, lastView);
    if (start) setFocus({ rev: Date.now(), ...start });
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = () => queryClient.invalidateQueries({ queryKey: FARM_MAP_KEY });
  const run = async <T,>(work: () => Promise<T>, success?: string): Promise<T | undefined> => {
    setSaveState("saving");
    try {
      const result = await work();
      await refresh();
      if (success) toast.success(success);
      setSaveState("saved");
      return result;
    } catch (e: any) {
      toast.error(e.message ?? "Couldn't save");
      setSaveState(navigator.onLine ? "unsaved" : "offline");
      return undefined;
    }
  };

  const layers = state?.layers ?? [];
  const layerByKey = (key: string) => layers.find(l => l.key === key);
  const selectedPaddock = selection?.type === "paddock" ? state?.paddocks.find(p => p.id === selection.id) : undefined;
  const selectedFeature = selection?.type === "feature" ? state?.features.find(f => f.id === selection.id) : undefined;
  const selectedRecord = selection?.type === "record" ? records.find(r => r.id === selection.id) : undefined;
  const selectedHazard = selection?.type === "hazard" ? state?.hazards?.find(h => h.id === selection.id) : undefined;
  const paddocksLocked = !!layerByKey("paddocks")?.locked;

  // ----- Tools -----

  const cancelAll = () => {
    setMode({ kind: "view" });
    setPending(null);
    setEdit(null);
    setMeasure(null);
    setExclusionStart(false);
    setExclusionDraft(null);
    setPreview(null);
    setNewPlan(false);
    setJobDraft(null);
    setPickMachine(false);
    setWorksDraft(null);
    setWorksPreview(null);
  };
  const lineFor = (pastureId: string) => ({ key: crypto.randomUUID(), pastureId, rateUnit: "kg/ha" });
  const startJob = (d: JobDraft) => {
    if (!canCreate) return toast.error(isContractor ? "Contractors work on the jobs shared with them" : "Viewers can look but not record");
    cancelAll();
    setPlanId(null);
    setJobId(null);
    setSelection(null);
    setJobDraft(d);
    setMode({ kind: "pick" });
    setPanel("right");
  };

  const [drawLayerKey, setDrawLayerKey] = useState<string | undefined>();
  const startDraw = (target: DrawTarget, shape: DrawShape, forPaddockId?: string, layerKey?: string) => {
    if (target === "equipment" && !canReportHazard) return toast.error("Only the farm's staff can move machines on the map");
    if (target === "equipment") { cancelAll(); setDrawTarget(target); setDrawFor(forPaddockId ?? null); setDrawLayerKey(undefined); setMode({ kind: "draw", shape: "Marker" }); setPanel("right"); return; }
    if (target === "hazard" ? !canReportHazard : !canEdit && target !== "job" && target !== "run") return toast.error("Only owners and managers can change the farm map");
    if (target === "paddock" && paddocksLocked) return toast.error("The paddocks layer is locked. Unlock it in Layers first.");
    if (target !== "zone" && target !== "job" && target !== "run") cancelAll(); else { setMode({ kind: "view" }); setPending(null); setEdit(null); }
    setDrawTarget(target);
    setDrawFor(forPaddockId ?? null);
    setDrawLayerKey(layerKey);
    if (!forPaddockId && target !== "zone" && target !== "job" && target !== "run") setSelection(null);
    if (target === "hazard" && forPaddockId) setSelection({ type: "hazard", id: forPaddockId });
    setMode({ kind: "draw", shape });
    setPanel("right");
  };

  const startAsset = (type: string) => {
    const t = assetTypeOf(type);
    if (!t) return;
    startDraw("feature", ASSET_SHAPE[t.shapes[0]], undefined, "assets");
    setDrawAsset(type);
  };

  const onDrawn = useCallback(async (shape: Drawn) => {
    setMode({ kind: "view" });
    if (drawTarget === "works") {
      if (shape.geometry.type !== "LineString") return toast.error("Draw the planned works as a line");
      const line = shape.geometry as GeoJSON.LineString;
      setWorksDraft(d => (d ? { ...d, geometry: line } : newWorksDraft("fence", line)));
      setPanel("right");
      return;
    }
    if (drawTarget === "equipment") {
      // Putting a machine where it is
      const id = drawFor;
      if (!id || shape.geometry.type !== "Point") return;
      const [lng, lat] = shape.geometry.coordinates;
      const ok = await run(() => farmMap.placeMachine(id, { lat, lng }), "Machine put on the map");
      if (ok !== undefined) {
        queryClient.invalidateQueries({ queryKey: ["/api/farm-map/equipment"] });
        setSelection({ type: "equipment", id });
      }
      return;
    }
    if (drawTarget === "run") {
      setMode({ kind: "pick" });
      if (shape.geometry.type !== "LineString") return toast.error("Draw the run as a line");
      setJobDraft(d => d && ({ ...d, run: shape.geometry as GeoJSON.LineString }));
      return;
    }
    if (drawTarget === "job") {
      setMode({ kind: "pick" });
      if (shape.kind !== "polygon") return toast.error("Draw the treated area as a closed shape");
      // The paddock it's in, for the paddock history
      const centre = turf.pointOnFeature(shape.geometry as any);
      const pd = state?.paddocks.find(p => p.geometry && turf.booleanPointInPolygon(centre, p.geometry as any));
      setJobDraft(d => d && ({ ...d, lines: [...d.lines, { key: crypto.randomUUID(), pastureId: pd?.id ?? null, geometry: shape.geometry, name: pd ? `${pd.name} (part)` : "Drawn area", rateUnit: "kg/ha" }] }));
      return;
    }
    if (drawTarget === "hazard") {
      // Placing a hazard already in the register, or drawing a new one to describe
      if (drawFor) {
        const id = drawFor;
        const ok = await run(() => safety.updateHazard(id, { geometry: shape.geometry, radiusM: shape.kind === "circle" ? shape.radiusM ?? null : null }), "Hazard placed on the map");
        if (ok) setSelection({ type: "hazard", id });
        return;
      }
      setPending({ ...shape, target: "hazard" });
      return;
    }
    if (drawTarget === "exclusion") {
      setExclusionStart(false);
      setExclusionDraft({ sourceKind: shape.kind === "polygon" ? "area" : "around", geometry: shape.geometry });
      return;
    }
    if (drawTarget === "zone" && planId) {
      if (shape.kind !== "polygon") return toast.error("A zone needs to be a closed area");
      const last = openPlan?.zones[openPlan.zones.length - 1];
      await run(() => farmMap.addZone(planId, { geometry: shape.geometry, productName: last?.productName ?? null, productId: last?.productId ?? null, rateUnit: last?.rateUnit }), "Zone added. Set its rate.");
      await queryClient.invalidateQueries({ queryKey: ["/api/farm-map/plans", planId] });
      return;
    }
    const target = shape.kind === "polygon" && (drawTarget === "paddock" || drawTarget === "feature") ? drawTarget : "feature";
    setPending({ ...shape, target, forPaddockId: target === "paddock" ? drawFor ?? undefined : undefined, layerKey: target === "feature" ? drawLayerKey : undefined,
      assetType: target === "feature" && drawLayerKey === "assets" ? drawAsset ?? undefined : undefined });
  }, [drawTarget, drawFor, drawLayerKey, drawAsset, planId, openPlan, state]); // eslint-disable-line react-hooks/exhaustive-deps

  const startEdit = (target: Selection) => {
    if (!state || !canEdit) return;
    const geometry = target.type === "paddock" ? state.paddocks.find(p => p.id === target.id)?.geometry
      : target.type === "hazard" ? state.hazards.find(h => h.id === target.id)?.geometry : state.features.find(f => f.id === target.id)?.geometry;
    const radius = target.type === "feature" ? state.features.find(f => f.id === target.id)?.radiusM ?? null
      : target.type === "hazard" ? state.hazards.find(h => h.id === target.id)?.radiusM ?? null : null;
    if (!geometry) return toast.error("This has no shape to edit yet");
    setEdit({ target, original: geometry, originalRadius: radius, history: [{ g: geometry, r: radius }], index: 0 });
    setMode({ kind: "edit", target });
    setEditRevision(r => r + 1);
  };

  const onEditChange = useCallback((g: GeoJSON.Geometry, r: number | null) => {
    setEdit(e => {
      if (!e) return e;
      // One drag can report the same change twice; keep a single undo step
      const last = e.history[e.index];
      if (last.r === r && JSON.stringify(last.g) === JSON.stringify(g)) return e;
      return { ...e, history: [...e.history.slice(0, e.index + 1), { g, r }], index: e.index + 1 };
    });
  }, []);

  const undo = () => {
    if (!edit || edit.index === 0) return;
    setEdit({ ...edit, index: edit.index - 1 });
    setEditRevision(r => r + 1);
  };
  const redo = () => {
    if (!edit || edit.index >= edit.history.length - 1) return;
    setEdit({ ...edit, index: edit.index + 1 });
    setEditRevision(r => r + 1);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !edit) return;
      if (e.key.toLowerCase() === "z" && !e.shiftKey) { e.preventDefault(); undo(); }
      if (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey)) { e.preventDefault(); redo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const [editNote, setEditNote] = useState("");
  const saveEdit = async () => {
    if (!edit) return;
    const current = edit.history[edit.index];
    const ok = edit.target.type === "paddock"
      ? await run(() => farmMap.setBoundary(edit.target.id, { geometry: current.g, note: editNote || "Boundary edited" }), "Boundary saved. Earlier records keep the old one.")
      : edit.target.type === "hazard"
      ? await run(() => safety.updateHazard(edit.target.id, { geometry: current.g, radiusM: current.r }), "Hazard moved")
      : await run(() => farmMap.updateFeature(edit.target.id, { geometry: current.g, radiusM: current.r, version: state?.features.find(f => f.id === edit.target.id)?.version }), "Shape saved");
    if (ok !== undefined) {
      setEdit(null);
      setEditNote("");
      setMode({ kind: "view" });
    }
  };

  const onSplitLine = useCallback(async (line: GeoJSON.LineString) => {
    if (mode.kind !== "split") return;
    const paddock = state?.paddocks.find(p => p.id === mode.paddockId);
    const newName = window.prompt("Name for the new paddock", `${paddock?.name ?? "Paddock"} B`);
    setMode({ kind: "view" });
    if (!newName) return;
    const result = await run(() => farmMap.split(mode.paddockId, line, newName.trim()));
    if (result) toast.success(`Split: ${fmtHa(result.kept.areaHa)} kept, ${result.created.name} ${fmtHa(result.created.areaHa)}`);
  }, [mode, state]); // eslint-disable-line react-hooks/exhaustive-deps

  const onPick = useCallback((sel: Selection | null) => {
    if (mode.kind === "merge") {
      if (!sel || sel.type !== "paddock" || sel.id === mode.keepId) return;
      setMode({ ...mode, picks: mode.picks.includes(sel.id) ? mode.picks.filter(i => i !== sel.id) : [...mode.picks, sel.id] });
      return;
    }
    if (mode.kind === "pick") {
      if (!sel || sel.type !== "paddock") return;
      if (!state?.paddocks.find(p => p.id === sel.id)?.geometry) return toast.error("That paddock has no boundary yet. Draw the treated area instead.");
      setJobDraft(d => d && ({
        ...d, lines: d.lines.some(l => l.pastureId === sel.id && !l.geometry) ? d.lines.filter(l => !(l.pastureId === sel.id && !l.geometry)) : [...d.lines, lineFor(sel.id)],
      }));
      return;
    }
    setSelection(sel);
    if (sel?.type === "job") { setPlanId(null); setJobId(sel.id); } else setJobId(null);
    if (sel) setPanel("right");
  }, [mode, state]); // eslint-disable-line react-hooks/exhaustive-deps

  const goTo = (geometry: GeoJSON.Geometry | null | undefined) => {
    if (!geometry) return;
    setFocus({ rev: Date.now(), bounds: turf.bbox(geometry) as [number, number, number, number] });
  };

  // ----- Search -----
  const q = search.trim().toLowerCase();
  const matches = useMemo(() => {
    if (!state || !q) return [];
    return [
      ...state.paddocks.filter(p => p.name.toLowerCase().includes(q) || String(p.paddockNumber ?? "") === q)
        .map(p => ({ sel: { type: "paddock" as const, id: p.id }, label: `Paddock ${p.paddockNumber ?? ""} ${p.name}`, geometry: p.geometry })),
      ...state.features.filter(f => (f.name ?? "").toLowerCase().includes(q))
        .map(f => ({ sel: { type: "feature" as const, id: f.id }, label: `${f.name} · ${layers.find(l => l.id === f.layerId)?.name}`, geometry: f.geometry })),
      ...(state.hazards ?? []).filter(h => h.title.toLowerCase().includes(q))
        .map(h => ({ sel: { type: "hazard" as const, id: h.id }, label: `${h.title} · hazard`, geometry: h.geometry })),
      ...records.filter(r => `${r.properties.title} ${r.properties.label}`.toLowerCase().includes(q))
        .map(r => ({ sel: { type: "record" as const, id: r.id }, label: `${r.properties.title} · ${r.properties.occurredAt.slice(0, 10)}`, geometry: r.geometry })),
    ].slice(0, 12);
  }, [q, state, records, layers]);

  if (isLoading || !state) {
    return <div className="p-6 text-sm text-muted-foreground">{error ? (error as Error).message : "Loading the farm map…"}</div>;
  }

  const statusLabel = { saved: "All changes saved", unsaved: "Unsaved changes", saving: "Saving…", offline: "Offline: map changes need a connection" }[saveState];
  const mappedTotal = state.paddocks.reduce((s, p) => s + (p.areaHa ?? 0), 0);
  const basemapDef = BASEMAPS.find(b => b.key === shownBasemap) ?? BASEMAPS[0];

  return (
    <div className="flex flex-col h-[calc(100dvh-4rem)] min-h-[480px]">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-2 border-b bg-background px-3 py-2">
        <h1 className="text-lg font-bold text-pulse-forest mr-2">Farm map</h1>
        <div className="relative flex-1 min-w-[160px] max-w-sm">
          <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="pl-8 h-9" placeholder="Paddock, feature, product, docket…" value={search} onChange={e => setSearch(e.target.value)} aria-label="Search the map" />
          {matches.length > 0 && (
            <ul className="absolute z-[1000] mt-1 w-full rounded-md border bg-popover shadow-lg max-h-72 overflow-y-auto">
              {matches.map(m => (
                <li key={`${m.sel.type}-${m.sel.id}`}>
                  <button className="w-full text-left text-sm px-3 py-2 hover:bg-muted" onClick={() => { onPick(m.sel); goTo(m.geometry); setSearch(""); }}>{m.label}</button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <select className="h-9 rounded-md border bg-background px-2 text-sm" value={season} onChange={e => setSeason(e.target.value)} aria-label="Season">
          {previousSeasons(5).map(s => <option key={s} value={s}>Season {s}</option>)}
        </select>
        <Input type="date" className="h-9 w-[9.5rem]" value={range.from} onChange={e => setRange(r => ({ ...r, from: e.target.value }))} aria-label="From" />
        <Input type="date" className="h-9 w-[9.5rem]" value={range.to} onChange={e => setRange(r => ({ ...r, to: e.target.value }))} aria-label="To" />
        <span className={cn("text-xs px-2 py-1 rounded-full border flex items-center gap-1",
          saveState === "saved" && "text-green-800 bg-green-50 border-green-200",
          saveState === "unsaved" && "text-amber-800 bg-amber-50 border-amber-300",
          saveState === "saving" && "text-blue-800 bg-blue-50 border-blue-200",
          saveState === "offline" && "text-red-800 bg-red-50 border-red-200")} role="status">
          {saveState === "offline" && <CloudOff className="h-3.5 w-3.5" />}{statusLabel}
        </span>
        {outbox.pending.length > 0 && (
          <span className="text-xs px-2 py-1 rounded-full border text-blue-800 bg-blue-50 border-blue-200" role="status">
            {outbox.pending.length} job change{outbox.pending.length === 1 ? "" : "s"} waiting to upload
          </span>
        )}
        {!isContractor && canRecord && <Button asChild variant="outline" className="h-9"><Link href="/app/farm-map/reports">Reports</Link></Button>}
        {canCreate && (
          <AddActivityMenu
            onJob={(activity: Activity) => startJob({ activity, lines: selectedPaddock?.geometry ? [lineFor(selectedPaddock.id)] : [] })}
            onOther={() => openNewRecord({ type: "feed_out", pastureIds: selectedPaddock ? [selectedPaddock.id] : [] })} />
        )}
      </div>

      {outbox.problems.length > 0 && (
        <div className="border-b bg-red-50 dark:bg-red-950/30 px-3 py-2 text-sm space-y-1" role="alert">
          {outbox.problems.map(i => (
            <div key={i.id} className="flex flex-wrap items-center gap-2">
              <span><strong>{i.label}</strong> saved on this device {new Date(i.createdAt).toLocaleString()} wasn't uploaded: {i.state === "conflict" ? "the job was changed by someone else since. Open the job, check it, and enter the change again if it's still needed." : i.error}</span>
              <Button size="sm" variant="ghost" onClick={() => outbox.discard(i.id)}>Dismiss</Button>
            </div>
          ))}
        </div>
      )}
      {jobDraftSaved && !jobDraft && (
        <div className="flex flex-wrap items-center gap-2 border-b bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-sm">
          Unsaved {jobDraftSaved.activity ?? "fertiliser"} job ({jobDraftSaved.lines.length} area{jobDraftSaved.lines.length === 1 ? "" : "s"}) from this device.
          <Button size="sm" variant="outline" onClick={() => { startJob(jobDraftSaved); }}>Carry on</Button>
          <Button size="sm" variant="ghost" onClick={() => { writeJson(JOB_DRAFT_KEY, null); setJobDraftSaved(null); }}>Discard</Button>
        </div>
      )}
      {draft && !dirty && (
        <div className="flex flex-wrap items-center gap-2 border-b bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-sm">
          Unsaved {draft.kind === "pending" ? "drawing" : "boundary edit"} from {new Date(draft.at).toLocaleString()}.
          <Button size="sm" variant="outline" onClick={() => {
            if (draft.kind === "pending") setPending(draft.pending);
            else {
              startEdit(draft.target);
              setEdit(e => (e ? { ...e, history: [...e.history, { g: draft.geometry, r: draft.radius }], index: 1 } : e));
              setEditRevision(r => r + 1);
            }
            setDraft(null);
          }}>Restore it</Button>
          <Button size="sm" variant="ghost" onClick={() => { writeJson(DRAFT_KEY, null); setDraft(null); }}>Discard</Button>
        </div>
      )}

      <div className={cn("relative flex-1 grid min-h-0", layersHidden ? "md:grid-cols-[1fr_320px]" : "md:grid-cols-[280px_1fr_320px]")}>
        {/* Left panel: layers, paddocks, saved views */}
        <aside className={cn("bg-background border-r overflow-y-auto z-[600]",
          "absolute inset-y-0 left-0 w-[85%] max-w-xs md:static md:w-auto md:max-w-none",
          panel === "left" ? "block" : layersHidden ? "hidden" : "hidden md:block")}>
          <LeftPanel
            state={state} canEdit={canEdit} visible={visible} setVisible={setVisible}
            onHidePanel={() => { setLayersHidden(true); setPanel(null); }}
            onSelectPaddock={id => { const p = state.paddocks.find(x => x.id === id); onPick({ type: "paddock", id }); goTo(p?.geometry); }}
            mapView={mapView} basemap={basemap}
            onApplyView={v => { setBasemap(v.basemap); setVisible(prev => ({ ...prev, ...v.layers })); setFocus({ rev: Date.now(), lat: v.lat, lng: v.lng, zoom: v.zoom }); }}
            run={run}
            onSelectExclusion={id => { cancelAll(); setPlanId(null); onPick({ type: "exclusion", id }); goTo(state.exclusions.find(e => e.id === id)?.geometry); }}
            onAddExclusion={() => { if (!canEdit) return; cancelAll(); setPlanId(null); setSelection(null); setExclusionStart(true); setPanel("right"); }}
            onOpenPlan={id => { cancelAll(); setPlanId(id); setPanel("right"); }}
            onNewPlan={() => { cancelAll(); setPlanId(null); setNewPlan(true); setPanel("right"); }}
            jobs={jobs} canRecord={canCreate}
            onOpenJob={id => { cancelAll(); setPlanId(null); setJobId(id); setSelection({ type: "job", id }); setPanel("right"); goTo(jobs.find(j => j.id === id)?.lines?.[0]?.geometry); }}
            onNewJob={activity => startJob({ activity, lines: [] })}
            onSelectHazard={id => { const h = state.hazards.find(x => x.id === id); onPick({ type: "hazard", id }); if (h?.geometry) goTo(h.geometry); }}
            onImport={file => {
              cancelAll(); setSelection(null); setImportFile(file); setPanel("right");
              goTo({ type: "GeometryCollection", geometries: file.items.map(i => i.geometry) } as GeoJSON.GeometryCollection);
            }}
          />
        </aside>

        {/* Map */}
        <div className="relative min-h-0">
          <FarmMapCanvas
            state={state} visible={visible} records={records} basemap={shownBasemap} selection={selection} mode={mode}
            editGeometry={edit ? edit.history[edit.index].g : null}
            pending={pending}
            overlays={overlays}
            editRadius={edit ? edit.history[edit.index].r : null}
            editRevision={editRevision} focus={focus} initialView={lastView} showLabels={showLabels}
            onPick={onPick} onDrawn={onDrawn} onEditChange={onEditChange} onMeasure={setMeasure}
            onSplitLine={onSplitLine} onMove={setMapView} onAttribution={setAttribution}
            onOverlayDrop={(o, lngLat) => {
              setDropRev(r => r + 1); // the badge goes back where it belongs unless the move is proposed
              if (o.sel?.type !== "mob") return;
              const mob = mobs.find(m => m.id === o.sel!.id);
              const to = paddockAt(state, lngLat);
              if (!mob) return;
              if (!to) return void toast.error("Drop the mob on a paddock");
              if (to.id === (proposedMove?.mobId === mob.id ? proposedMove.toPastureId : mob.pastureId)) return;
              if (to.id === mob.pastureId) { setProposedMove(null); return; }
              setProposedMove({ mobId: mob.id, toPastureId: to.id });
              onPick({ type: "mob", id: mob.id });
            }}
          />
          {/* Toolbar */}
          <div className="absolute left-14 top-2 z-[500] flex flex-wrap gap-1 rounded-lg bg-background/95 p-1 shadow-md max-w-[calc(100%-4.5rem)]">
            <Button size="sm" variant={layersHidden ? "outline" : "ghost"} className={layersHidden ? "" : "md:hidden"} title="Show the layers panel"
              onClick={() => { if (layersHidden) { setLayersHidden(false); if (!window.matchMedia("(min-width: 768px)").matches) setPanel("left"); } else setPanel(panel === "left" ? null : "left"); }}
              aria-label="Layers and paddocks"><Layers className="h-4 w-4" />{layersHidden && <span className="ml-1 hidden md:inline">Layers</span>}</Button>
            {canEdit && (
              <>
                <Button size="sm" variant={mode.kind === "draw" && drawTarget === "paddock" ? "default" : "ghost"} onClick={() => startDraw("paddock", "Polygon")} title="Draw a paddock"><Square className="h-4 w-4 mr-1" />Paddock</Button>
                <Button size="sm" variant={mode.kind === "draw" && drawLayerKey === "boundary" ? "default" : "ghost"} onClick={() => startDraw("feature", "Polygon", undefined, "boundary")} title="Draw the farm boundary"><Square className="h-4 w-4 mr-1" />Boundary</Button>
                <Button size="sm" variant={mode.kind === "draw" && drawLayerKey === "fences" ? "default" : "ghost"} onClick={() => startDraw("feature", "Line", undefined, "fences")} title="Draw a fence line"><Spline className="h-4 w-4 mr-1" />Fence</Button>
                <Button size="sm" variant={(mode.kind === "draw" && drawTarget === "works") || worksDraft ? "default" : "ghost"} onClick={() => startDraw("works", "Line")} title="Plan a new fence, race or water line: its length, cost and any paddock it splits"><Construction className="h-4 w-4 mr-1" />Plan works</Button>
                <ToolMenu disabled={!canEdit} active={mode.kind === "draw" && drawTarget === "feature" && drawLayerKey !== "poi"} onPick={shape => startDraw("feature", shape)} />
                <Button size="sm" variant={mode.kind === "draw" && drawLayerKey === "poi" ? "default" : "ghost"} onClick={() => startDraw("feature", "Marker", undefined, "poi")} title="Mark a point of interest: first aid kit, assembly point, fuel store…"><MapPin className="h-4 w-4 mr-1" />Point of interest</Button>
                <AssetMenu disabled={!canEdit} active={mode.kind === "draw" && drawLayerKey === "assets"} onPick={startAsset} />
              </>
            )}
            {canReportHazard && (
              <ToolMenu label="Hazard" icon={AlertTriangle} disabled={false} active={mode.kind === "draw" && drawTarget === "hazard"} onPick={shape => startDraw("hazard", shape)} />
            )}
            {canReportHazard && (
              <Button size="sm" variant={pickMachine || (mode.kind === "draw" && drawTarget === "equipment") ? "default" : "ghost"} onClick={() => { cancelAll(); setSelection(null); setPickMachine(true); setPanel("right"); }} title="Put a tractor or other machine on the map"><Tractor className="h-4 w-4 mr-1" />Machine</Button>
            )}
            <Button size="sm" variant={showLabels ? "secondary" : "ghost"} onClick={() => setShowLabels(v => !v)} aria-pressed={showLabels} title="Show names on points of interest and hazards"><Tag className="h-4 w-4 mr-1" />Labels</Button>
            <Button size="sm" variant={mode.kind === "measure" ? "default" : "ghost"} onClick={() => { if (mode.kind === "measure") { setMode({ kind: "view" }); setMeasure(null); } else { cancelAll(); setMode({ kind: "measure" }); setPanel("right"); } }} title="Measure distance and area">
              <Ruler className="h-4 w-4 mr-1" />Measure
            </Button>
            {edit && (
              <>
                <Button size="sm" variant="ghost" onClick={undo} disabled={edit.index === 0} title="Undo (Ctrl+Z)"><Undo2 className="h-4 w-4" /></Button>
                <Button size="sm" variant="ghost" onClick={redo} disabled={edit.index >= edit.history.length - 1} title="Redo (Ctrl+Y)"><Redo2 className="h-4 w-4" /></Button>
              </>
            )}
            {mode.kind !== "view" && mode.kind !== "pick" && <Button size="sm" variant="ghost" onClick={() => (mode.kind === "draw" && drawTarget === "job" ? setMode({ kind: "pick" }) : cancelAll())}><X className="h-4 w-4 mr-1" />Cancel</Button>}
            <select className="h-8 rounded-md border bg-background px-1 text-xs" value={colourBy} onChange={e => setColourBy(e.target.value as DashboardLayer | "")} aria-label="Colour paddocks by">
              <option value="">Colour paddocks by…</option>
              {DASHBOARD_LAYERS.map(l => <option key={l.key} value={l.key}>{l.label}</option>)}
            </select>
            <select className="h-8 rounded-md border bg-background px-1 text-xs" value={basemap} onChange={e => setBasemap(e.target.value)} aria-label="Aerial imagery">
              {BASEMAPS.map(b => <option key={b.key} value={b.key} disabled={!b.available}>{b.label}{b.available ? "" : " (needs key)"}</option>)}
            </select>
            {currentFarm?.id && <OfflineMapButton farmId={currentFarm.id} bounds={farmBounds(state)} online={online} />}
          </div>
          {mode.kind === "pick" && (
            <div className="absolute bottom-6 left-1/2 -translate-x-1/2 z-[500] rounded-md bg-background/95 px-3 py-2 text-sm shadow">Tap paddocks to add them to the job. Tap again to remove.</div>
          )}
          {(mode.kind === "draw" || mode.kind === "split") && (
            <div className="absolute bottom-6 left-1/2 -translate-x-1/2 z-[500] rounded-md bg-background/95 px-3 py-2 text-sm shadow">
              {mode.kind === "draw" && drawTarget === "works" ? `Tap along the planned line. To split a paddock, start and finish outside its edges. Tap the last point again to finish.${measure && measure.lengthM > 0 ? ` Length: ${fmtM(measure.lengthM)}` : ""}`
                : mode.kind === "draw" && drawTarget === "run" ? "Tap along the irrigator run. Tap the last point again to finish."
                : mode.kind === "draw" && drawTarget === "job" ? `Draw the area that was (or will be) ${jobDraft?.activity === "spray" ? "sprayed" : "spread"}. Tap the first corner to finish. Exclusions are taken off on save.`
                : mode.kind === "draw" && drawTarget === "zone" ? "Draw the zone. Corners snap to the paddock edge and other zones. Tap the first corner to finish."
                : mode.kind === "split" ? "Draw a line across the paddock, from outside one edge to outside the other. Tap the last point again to finish."
                : mode.kind === "draw" && drawTarget === "hazard" ? (mode.shape === "Marker" ? "Tap where the hazard is." : mode.shape === "Line" ? "Tap along the hazard, e.g. a power line or bank. Tap the last point again to finish." : mode.shape === "Circle" ? "Tap the centre of the hazard, then drag out how far around it to keep clear." : "Tap each corner of the hazard area. Tap the first corner to close it.")
                : mode.kind === "draw" && drawTarget === "equipment" ? `Tap where ${state?.equipment?.find(e => e.id === drawFor)?.name ?? placingName ?? "the machine"} is.`
                : drawLayerKey === "assets" && drawAsset ? (mode.shape === "Marker" ? `Tap where the ${assetTypeOf(drawAsset)?.label.toLowerCase()} is.` : mode.shape === "Line" ? `Tap along the ${assetTypeOf(drawAsset)?.label.toLowerCase()}. Tap the last point again to finish.` : `Tap each corner of the ${assetTypeOf(drawAsset)?.label.toLowerCase()}. Tap the first corner to close it.`)
                : mode.shape === "Marker" && drawLayerKey === "poi" ? "Tap where it is."
                : mode.shape === "Polygon" && drawLayerKey === "boundary" ? "Tap each corner of the farm boundary. Tap the first corner to close it. Corners snap to paddock edges."
                : mode.shape === "Polygon" ? "Tap each corner. Tap the first corner to close the shape. Corners snap to nearby paddocks."
                : mode.shape === "Line" && drawLayerKey === "fences" ? "Tap each corner post along the fence. Points snap to paddock edges and other fences. Tap the last point again to finish."
                : mode.shape === "Line" ? "Tap each point along the line. Tap the last point again to finish."
                : mode.shape === "Circle" ? "Tap the centre, then drag out the radius."
                : "Tap where it goes."}
            </div>
          )}
          {colourBy && <DashboardLegend result={dashboard} state={state} onClose={() => setColourBy("")} />}
          {shownBasemap === "google" && basemapDef.available && !attribution.startsWith("Google imagery couldn't") && (
            <img src="https://maps.gstatic.com/mapfiles/api-3/images/google_white5_hdpi.png" alt="Google" width={66} height={26} className="absolute bottom-5 left-2 z-[400] pointer-events-none" />
          )}
          <div className="absolute bottom-0 left-0 z-[400] bg-background/80 px-2 py-0.5 text-[10px] text-muted-foreground max-w-[70%] truncate" title={basemapDef.captureNote}>
            {attribution} · {basemapDef.captureNote}
          </div>
        </div>

        {/* Right panel: what's selected, being drawn, edited or measured */}
        <aside className={cn("bg-background border-l overflow-y-auto z-[600] p-3 space-y-3",
          "absolute inset-x-0 bottom-0 max-h-[55%] border-t md:static md:max-h-none md:border-t-0",
          panel === "right" || pending || edit || pickMachine || importFile || worksDraft || mode.kind !== "view" || exclusionStart || exclusionDraft || planId || newPlan || jobDraft || jobId ? "block" : "hidden md:block")}>
          <button className="md:hidden absolute right-2 top-2" onClick={() => setPanel(null)} aria-label="Close panel"><X className="h-4 w-4" /></button>

          {importFile ? (
            <ImportPanel key={importFile.items.length + (importFile.nameField ?? "")} file={importFile} state={state} layers={layers} run={run}
              onPreview={setImportPreview} onDone={() => { setImportFile(null); setImportPreview([]); }} />
          ) : worksDraft ? (
            <WorksPlanForm draft={worksDraft} setDraft={fn => setWorksDraft(d => (d ? fn(d) : d))} onPreview={setWorksPreview}
              onRedraw={() => { const d = worksDraft; startDraw("works", "Line"); setWorksDraft(d); }}
              onSaved={w => { setWorksDraft(null); setWorksPreview(null); setSelection({ type: "works", id: w.id }); }}
              onCancel={() => { setWorksDraft(null); setWorksPreview(null); }} />
          ) : pickMachine ? (
            <MachinePicker onCancel={() => setPickMachine(false)} onPick={(id, name) => { setPlacingName(name); startDraw("equipment", "Marker", id); }} />
          ) : pending?.target === "hazard" ? (
            <HazardForm pending={pending} onDiscard={() => setPending(null)} onSaved={id => { setPending(null); setSelection({ type: "hazard", id }); }} />
          ) : pending ? (
            <PendingForm
              pending={pending} layers={layers} canEdit={canEdit}
              onDiscard={() => setPending(null)}
              onSave={async (input) => {
                const ok = pending.target === "paddock" && pending.kind === "polygon"
                  ? await run(() => farmMap.createPaddock({ name: input.name, paddockNumber: input.paddockNumber, geometry: pending.geometry }), `${input.name} saved`)
                  : input.assetType
                    ? await run(() => farmMap.createAsset({ assetType: input.assetType!, kind: pending.kind as "point" | "line" | "polygon", name: input.name || null, notes: input.notes || null, geometry: pending.geometry }), `${assetTypeOf(input.assetType)?.label ?? "Asset"} added to the map`)
                    : await run(() => farmMap.createFeature({ layerId: input.layerId!, kind: pending.kind, name: input.name || null, notes: input.notes || null, geometry: pending.geometry, radiusM: pending.radiusM ?? null, properties: input.properties }), "Saved to the map");
                if (ok) {
                  setPending(null);
                  // Open the new asset, ready for photos and jobs
                  if (input.assetType) setSelection({ type: "feature", id: (ok as { id: string }).id });
                }
              }}
            />
          ) : edit ? (
            <div className="space-y-3">
              <h2 className="font-semibold">Editing {edit.target.type === "paddock" ? state.paddocks.find(p => p.id === edit.target.id)?.name : edit.target.type === "hazard" ? state.hazards.find(h => h.id === edit.target.id)?.title : state.features.find(f => f.id === edit.target.id)?.name ?? "shape"}</h2>
              <p className="text-sm text-muted-foreground">Drag corners to move them. Tap a small midpoint to add a corner. Right-click (or long-press) a corner to remove it. Corners snap to neighbouring paddocks.</p>
              <EditMeasure geometry={edit.history[edit.index].g} radius={edit.history[edit.index].r} />
              {edit.target.type === "paddock" && (
                <div className="space-y-1">
                  <Label htmlFor="edit-note">Why it changed (optional)</Label>
                  <Input id="edit-note" value={editNote} onChange={e => setEditNote(e.target.value)} placeholder="e.g. new fence along the race" />
                  <p className="text-xs text-muted-foreground">The old boundary is kept. Records already saved keep the area they had.</p>
                </div>
              )}
              <div className="flex gap-2">
                <Button className="bg-pulse-forest hover:bg-pulse-forest-dark" onClick={saveEdit} disabled={edit.index === 0}><Save className="h-4 w-4 mr-1" />Save</Button>
                <Button variant="outline" onClick={cancelAll}>Cancel</Button>
              </div>
            </div>
          ) : mode.kind === "measure" ? (
            <div className="space-y-2">
              <h2 className="font-semibold">Measure</h2>
              <p className="text-sm text-muted-foreground">Tap points on the map. Three or more points also give an area.</p>
              <dl className="grid grid-cols-2 gap-2 text-sm">
                <dt className="text-muted-foreground">Distance</dt><dd className="font-semibold tabular-nums">{measure ? fmtM(measure.lengthM) : "—"}</dd>
                <dt className="text-muted-foreground">Area</dt><dd className="font-semibold tabular-nums">{measure?.areaHa != null ? `${measure.areaHa.toFixed(3)} ha` : "—"}</dd>
              </dl>
              <Button size="sm" variant="outline" onClick={() => setEditRevision(r => r + 1)}>Start again</Button>
            </div>
          ) : mode.kind === "merge" ? (
            <div className="space-y-2">
              <h2 className="font-semibold">Merge into {state.paddocks.find(p => p.id === mode.keepId)?.name}</h2>
              <p className="text-sm text-muted-foreground">Tap the paddocks to join to it. They're archived; their records keep their history.</p>
              <ul className="text-sm list-disc pl-5">{mode.picks.map(id => <li key={id}>{state.paddocks.find(p => p.id === id)?.name}</li>)}</ul>
              <div className="flex gap-2">
                <Button className="bg-pulse-forest hover:bg-pulse-forest-dark" disabled={mode.picks.length === 0} onClick={async () => {
                  if (!window.confirm(`Merge ${mode.picks.length} paddock(s) into ${state.paddocks.find(p => p.id === mode.keepId)?.name}? This can't be undone here, but the old boundaries stay in the history.`)) return;
                  const r = await run(() => farmMap.merge(mode.keepId, mode.picks));
                  if (r) { toast.success(`Merged: ${fmtHa(r.areaHa)}`); setMode({ kind: "view" }); }
                }}><Merge className="h-4 w-4 mr-1" />Merge</Button>
                <Button variant="outline" onClick={cancelAll}>Cancel</Button>
              </div>
            </div>
          ) : exclusionStart ? (
            <ExclusionStart state={state} onCancel={cancelAll}
              onDraw={shape => startDraw("exclusion", shape)}
              onPick={d => { setExclusionStart(false); setExclusionDraft(d); }} />
          ) : exclusionDraft ? (
            <ExclusionEditor key={JSON.stringify(exclusionDraft).slice(0, 80)} state={state} draft={exclusionDraft} canEdit={canEdit} run={run}
              onPreview={setPreview} onDone={() => { setExclusionDraft(null); setPreview(null); }} />
          ) : jobDraft?.activity && WORK_ACTIVITIES.includes(jobDraft.activity) ? (
            <NewWorkForm key={jobDraft.activity} activity={jobDraft.activity} state={state} draft={jobDraft} setDraft={fn => setJobDraft(d => (d ? fn(d) : d))} jobs={jobs}
              onDrawPart={() => startDraw("job", "Polygon")} onDrawRun={() => startDraw("run", "Line")}
              onCreated={job => { setJobDraft(null); setMode({ kind: "view" }); setJobId(job.id); setSelection({ type: "job", id: job.id }); }}
              onCancel={() => { setJobDraft(null); setMode({ kind: "view" }); }} />
          ) : jobDraft?.activity === "spray" ? (
            <NewSprayForm state={state} draft={jobDraft} setDraft={fn => setJobDraft(d => (d ? fn(d) : d))}
              onDrawPart={() => startDraw("job", "Polygon")}
              onCreated={job => { setJobDraft(null); setMode({ kind: "view" }); setJobId(job.id); setSelection({ type: "job", id: job.id }); }}
              onCancel={() => { setJobDraft(null); setMode({ kind: "view" }); }} />
          ) : jobDraft ? (
            <NewJobForm state={state} draft={jobDraft} setDraft={fn => setJobDraft(d => (d ? fn(d) : d))}
              onDrawPart={() => startDraw("job", "Polygon")}
              onCreated={job => { setJobDraft(null); setMode({ kind: "view" }); setJobId(job.id); setSelection({ type: "job", id: job.id }); }}
              onCancel={() => { setJobDraft(null); setMode({ kind: "view" }); }} />
          ) : jobId ? (
            <JobPanel key={jobId} jobId={jobId} canEdit={canRecord} role={currentFarm?.role} onClose={() => { setJobId(null); setSelection(null); }}
              onJob={setOpenJob} onOpenJob={id => { setJobId(id); setSelection({ type: "job", id }); }} />
          ) : newPlan ? (
            <NewPlanForm state={state} selectedPaddockId={selectedPaddock?.id} run={run}
              onCreated={id => { setNewPlan(false); setPlanId(id); }} onCancel={() => setNewPlan(false)} />
          ) : planId ? (
            <PlanEditor planId={planId} state={state} canEdit={canEdit} run={run} onPlan={setOpenPlan}
              selectedZoneId={selection?.type === "zone" ? selection.id : undefined}
              onDrawZone={() => startDraw("zone", "Polygon")}
              onClose={() => { setPlanId(null); setOpenPlan(undefined); }}
              onOpenPlan={id => setPlanId(id)}
              onCreateJob={p => startJob({
                planId: p.id, title: p.name,
                lines: p.zones.map(z => ({ key: crypto.randomUUID(), pastureId: z.pastureId, geometry: z.geometry, name: z.name ?? null, productId: z.productId, rate: z.rate, rateUnit: z.rateUnit })),
              })} />
          ) : selection?.type === "exclusion" && state.exclusions.find(e => e.id === selection.id) ? (
            <ExclusionEditor key={selection.id} state={state} exclusion={state.exclusions.find(e => e.id === selection.id)} canEdit={canEdit} run={run}
              onPreview={setPreview} onDone={() => { setSelection(null); setPreview(null); }} />
          ) : selection?.type === "works" ? (
            <WorksPanel key={selection.id} id={selection.id} canEdit={canEdit} canFinish={canEdit} onPreview={setWorksPreview}
              onClose={() => { setSelection(null); setWorksPreview(null); }} />
          ) : selection?.type === "mob" && mobs.find(m => m.id === selection.id) ? (
            <MobPanel key={selection.id} mob={mobs.find(m => m.id === selection.id)!} state={state} canMove={canReportHazard}
              proposedTo={proposedMove?.mobId === selection.id ? proposedMove.toPastureId : null}
              onProposed={to => setProposedMove(to ? { mobId: selection.id, toPastureId: to } : null)}
              onClose={() => { setSelection(null); setProposedMove(null); }} />
          ) : selectedPaddock ? (
            <>
            {colourBy && dashboard && (
              <p className="rounded-md border bg-muted/40 p-2 text-sm">
                <span className="font-medium">{DASHBOARD_LAYERS.find(l => l.key === colourBy)?.label}:</span>{" "}
                {dashboard.values.find(v => v.pastureId === selectedPaddock.id)?.detail ?? "no records"}
              </p>
            )}
            <PaddockPanel
              paddock={selectedPaddock} canEdit={canEdit} locked={paddocksLocked} range={range}
              onEdit={() => startEdit({ type: "paddock", id: selectedPaddock.id })}
              onSplit={() => { setMode({ kind: "split", paddockId: selectedPaddock.id }); }}
              onMerge={() => setMode({ kind: "merge", keepId: selectedPaddock.id, picks: [] })}
              onDraw={() => startDraw("paddock", "Polygon", selectedPaddock.id)}
              run={run}
              onArchived={() => setSelection(null)}
              canRecord={canCreate}
              onAddJob={activity => startJob({ activity, lines: selectedPaddock.geometry ? [lineFor(selectedPaddock.id)] : [] })}
              onOpenJob={id => { setJobId(id); setSelection({ type: "job", id }); }}
            />
            <PaddockGrazing key={selectedPaddock.id} pastureId={selectedPaddock.id} />
            </>
          ) : selectedHazard ? (
            <HazardPanel key={selectedHazard.id} hazard={selectedHazard} canManage={canEdit} canReport={canReportHazard}
              onEditShape={() => startEdit({ type: "hazard", id: selectedHazard.id })}
              onPlace={() => startDraw("hazard", "Marker", selectedHazard.id)}
              onClosed={() => setSelection(null)} />
          ) : selection?.type === "equipment" ? (
            <EquipmentPanel key={selection.id} id={selection.id} canMove={canReportHazard} canJob={canCreate}
              onMove={() => startDraw("equipment", "Marker", selection.id)} onClose={() => setSelection(null)} />
          ) : selectedFeature?.assetType ? (
            <AssetPanel key={selectedFeature.id} id={selectedFeature.id} canPhoto={canReportHazard} canJob={canCreate}>
              {canEdit && (
                <details className="border-t pt-3">
                  <summary className="cursor-pointer text-sm font-semibold">Name, notes and where it is</summary>
                  <div className="pt-3"><FeaturePanel feature={selectedFeature} layers={layers} canEdit={canEdit} onEdit={() => startEdit({ type: "feature", id: selectedFeature.id })} run={run} onDeleted={() => setSelection(null)} /></div>
                </details>
              )}
            </AssetPanel>
          ) : selectedFeature ? (
            <FeaturePanel feature={selectedFeature} layers={layers} canEdit={canEdit} onEdit={() => startEdit({ type: "feature", id: selectedFeature.id })} run={run} onDeleted={() => setSelection(null)} />
          ) : selectedRecord ? (
            <div className="space-y-2">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">{recordTypeDef(selectedRecord.properties.type as any).label} record</p>
              <h2 className="font-semibold">{selectedRecord.properties.title}</h2>
              <p className="text-sm">{new Date(selectedRecord.properties.occurredAt).toLocaleString()}</p>
              {selectedRecord.properties.label && <p className="text-sm">{selectedRecord.properties.label}</p>}
              {selectedRecord.properties.withholdingActive && <p className="text-sm font-medium text-red-700">Still in grazing withholding</p>}
              <p className="text-xs text-muted-foreground">Drawn area from the record (manually recorded, not GPS evidence).</p>
              <Button asChild size="sm" variant="outline"><Link href="/app/records">Open Records</Link></Button>
            </div>
          ) : (
            <div className="space-y-3 text-sm">
              <h2 className="font-semibold">{currentFarm?.name ?? "Farm"}</h2>
              <p>{state.paddocks.filter(p => p.geometry).length} of {state.paddocks.length} paddocks mapped · {fmtHa(mappedTotal)} mapped</p>
              {canEdit ? (
                <p className="text-muted-foreground">Tap <strong>Paddock</strong> to draw a paddock over the aerial photo, or tap a paddock to see its history, edit, split or merge it. Everything saves to the farm, not this device.</p>
              ) : (
                <p className="text-muted-foreground">Tap a paddock to see its activity. Owners and managers can change the map.</p>
              )}
              <MobsList mobs={mobs} onOpen={id => { onPick({ type: "mob", id }); const m = mobs.find(x => x.id === id); goTo(state.paddocks.find(p => p.id === m?.pastureId)?.geometry); }} />
              <WorksList works={works} onOpen={id => { onPick({ type: "works", id }); goTo(works.find(w => w.id === id)?.geometry); }} />
              {state.paddocks.some(p => !p.geometry) && canEdit && (
                <div className="space-y-1">
                  <p className="font-medium">Not drawn yet</p>
                  <ul className="space-y-1">
                    {state.paddocks.filter(p => !p.geometry).map(p => (
                      <li key={p.id} className="flex items-center justify-between gap-2">
                        <span>{p.name}</span>
                        <Button size="sm" variant="outline" onClick={() => { setSelection({ type: "paddock", id: p.id }); startDraw("paddock", "Polygon", p.id); }}>Draw</Button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

function AddActivityMenu({ onJob, onOther }: { onJob: (a: Activity) => void; onOther: () => void }) {
  const [open, setOpen] = useState(false);
  const pick = (f: () => void) => { setOpen(false); f(); };
  return (
    <div className="relative ml-auto">
      <Button className="bg-pulse-forest hover:bg-pulse-forest-dark h-10" onClick={() => setOpen(o => !o)} aria-expanded={open}><Plus className="h-4 w-4 mr-1" />Add activity</Button>
      {open && (
        <div className="absolute right-0 top-full mt-1 w-52 rounded-md border bg-popover shadow-lg z-[1000]">
          {(Object.keys(ACTIVITY_LABELS) as Activity[]).map(a => (
            <button key={a} className="w-full text-left text-sm px-3 py-2 hover:bg-muted" onClick={() => pick(() => onJob(a))}>{ACTIVITY_LABELS[a]}</button>
          ))}
          <button className="w-full text-left text-sm px-3 py-2 hover:bg-muted border-t" onClick={() => pick(onOther)}>Grazing or other record</button>
        </div>
      )}
    </div>
  );
}

/**
 * The farm boundary's area and the fence lines' total length, by fence type
 */
function BoundaryAndFences({ state }: { state: MapState }) {
  const layer = (key: string) => state.layers.find(l => l.key === key)?.id;
  const boundary = state.features.filter(f => f.layerId === layer("boundary") && f.areaHa != null);
  const fences = state.features.filter(f => f.layerId === layer("fences") && f.lengthM != null);
  if (!boundary.length && !fences.length) return null;
  const byType = new Map<string, number>();
  fences.forEach(f => byType.set(f.properties?.fenceType ?? "Not set", (byType.get(f.properties?.fenceType ?? "Not set") ?? 0) + Number(f.lengthM)));
  const km = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);
  return (
    <section className="space-y-1 text-sm">
      <h2 className="text-sm font-semibold">Boundary and fences</h2>
      {boundary.length > 0 && <p className="tabular-nums">Farm boundary: {boundary.reduce((s, f) => s + Number(f.areaHa), 0).toFixed(2)} ha</p>}
      {fences.length > 0 && (
        <>
          <p className="tabular-nums">Fences: {km(fences.reduce((s, f) => s + Number(f.lengthM), 0))} in {fences.length} line{fences.length === 1 ? "" : "s"}</p>
          <ul className="text-xs text-muted-foreground tabular-nums">{Array.from(byType.entries()).map(([t, m]) => <li key={t}>{t}: {km(m)}</li>)}</ul>
        </>
      )}
    </section>
  );
}

/**
 * Who changed the map and when (managers): paddocks, boundaries, exclusions, layers, plans
 */
function MapHistory() {
  const [open, setOpen] = useState(false);
  const { data = [] } = useQuery<{ id: string; entityType: string; action: string; at: string; by: string | null; name: string | null; note: string | null }[]>({
    queryKey: ["/api/farm-map/audit"], enabled: open,
    queryFn: async () => { const r = await fetch("/api/farm-map/audit?limit=100", { credentials: "include" }); return r.ok ? r.json() : []; },
  });
  return (
    <details className="text-sm" onToggle={e => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="cursor-pointer font-semibold">Map edit history</summary>
      <ul className="mt-1 max-h-64 overflow-y-auto divide-y rounded-md border text-xs">
        {data.map(r => (
          <li key={r.id} className="px-2 py-1">
            <div className="flex justify-between gap-2"><span>{r.entityType.replace(/_/g, " ")} {r.action.replace(/_/g, " ")}{r.name ? `: ${r.name}` : ""}</span></div>
            <div className="text-muted-foreground">{new Date(r.at).toLocaleString()} · {r.by ?? "—"}{r.note ? ` · ${r.note}` : ""}</div>
          </li>
        ))}
        {open && data.length === 0 && <li className="px-2 py-1 text-muted-foreground">No changes recorded yet.</li>}
      </ul>
    </details>
  );
}

function ToolMenu({ active, disabled, onPick, label = "Draw", icon: Icon = Pencil }: { active: boolean; disabled: boolean; onPick: (s: DrawShape) => void; label?: string; icon?: any }) {
  const [open, setOpen] = useState(false);
  const tools: { shape: DrawShape; label: string; icon: any }[] = [
    { shape: "Polygon", label: "Area (polygon)", icon: Square },
    { shape: "Rectangle", label: "Rectangle", icon: Square },
    { shape: "Line", label: "Line", icon: Spline },
    { shape: "Marker", label: "Point", icon: MapPin },
    { shape: "Circle", label: "Circle", icon: CircleIcon },
  ];
  return (
    <div className="relative">
      <Button size="sm" variant={active ? "default" : "ghost"} disabled={disabled} onClick={() => setOpen(o => !o)}><Icon className="h-4 w-4 mr-1" />{label}</Button>
      {open && (
        <div className="absolute top-full left-0 mt-1 w-44 rounded-md border bg-popover shadow-lg z-[700]">
          {tools.map(t => (
            <button key={t.shape} className="w-full text-left text-sm px-3 py-2 hover:bg-muted flex items-center gap-2" onClick={() => { setOpen(false); onPick(t.shape); }}>
              <t.icon className="h-4 w-4" />{t.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function EditMeasure({ geometry, radius }: { geometry: GeoJSON.Geometry; radius: number | null }) {
  const text = radius ? `${Math.round(radius)} m radius · ${(Math.PI * radius * radius / 10000).toFixed(3)} ha`
    : geometry.type.includes("Polygon") ? `${(turf.area(geometry as any) / 10000).toFixed(3)} ha (saved area is worked out on the server)`
    : geometry.type.includes("LineString") ? fmtM(turf.length(turf.feature(geometry as any), { units: "meters" }))
    : "";
  return text ? <p className="text-sm font-medium tabular-nums">{text}</p> : null;
}

function PendingForm({ pending, layers, canEdit, onSave, onDiscard }: {
  pending: Pending; layers: MapLayer[]; canEdit: boolean;
  onSave: (v: { name: string; paddockNumber: number | null; layerId?: string; notes?: string; properties?: Record<string, unknown>; assetType?: string }) => void; onDiscard: () => void;
}) {
  const asPaddock = pending.target === "paddock" && pending.kind === "polygon";
  const usable = layers.filter(l => !["paddocks", "exclusions", "variable_rate", "restrictions", "hazards"].includes(l.key) && !l.locked);
  const [name, setName] = useState(pending.layerKey === "boundary" ? "Farm boundary" : "");
  const [num, setNum] = useState("");
  const [layerId, setLayerId] = useState(() => usable.find(l => l.key === (pending.layerKey ?? (pending.kind === "polygon" ? "fertiliser" : "features")))?.id ?? usable[0]?.id ?? "");
  const layerKey = usable.find(l => l.id === layerId)?.key;
  const [fenceType, setFenceType] = useState(FENCE_TYPES[0]);
  const [wires, setWires] = useState("");
  const [poi, setPoi] = useState<string>(POI_TYPES[0].key);
  const [water, setWater] = useState<FreshwaterValue>(() => ({ waterType: freshwaterChoices(pending.kind)[0]?.key ?? "stream" }));
  // Assets: the kinds that can be drawn with this shape
  const assetChoices = ASSET_TYPES.filter(t => (t.shapes as readonly string[]).includes(pending.kind));
  const [asset, setAsset] = useState<string>(() => pending.assetType ?? assetChoices[0]?.key ?? "");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const target = pending.forPaddockId;
  const area = pending.kind === "polygon" ? turf.area(pending.geometry as any) / 10000 : pending.kind === "circle" ? Math.PI * (pending.radiusM ?? 0) ** 2 / 10000 : null;
  const length = pending.kind === "line" ? turf.length(turf.feature(pending.geometry as any), { units: "meters" }) : null;
  const queryClient = useQueryClient();
  return (
    <form className="space-y-3" onSubmit={async e => {
      e.preventDefault();
      if (!canEdit) return;
      setSaving(true);
      try {
        if (asPaddock && target) {
          // Outline for an existing paddock that had none
          await farmMap.setBoundary(target, { geometry: pending.geometry, note: "First drawn" });
          await queryClient.invalidateQueries({ queryKey: FARM_MAP_KEY });
          toast.success("Paddock outline saved");
          onDiscard();
          return;
        }
        if (asPaddock && !name.trim()) { toast.error("Give the paddock a name"); return; }
        if (!asPaddock && !layerId) { toast.error("Choose a layer"); return; }
        if (layerKey === "assets") {
          if (!asset) { toast.error(`A ${pending.kind} can't be an asset. Draw it as a point, line or area.`); return; }
          await onSave({ name: name.trim(), paddockNumber: null, layerId, notes, assetType: asset });
          return;
        }
        await onSave({
          // A point of interest left unnamed is called what it is ("First aid kit")
          name: layerKey === "poi" && !name.trim() ? poiType(poi).label : layerKey === FRESHWATER_LAYER && !name.trim() ? freshwaterType(water.waterType)?.label ?? "" : name.trim(),
          paddockNumber: num === "" ? null : Number(num), layerId, notes,
          properties: layerKey === "fences" ? { fenceType, wires: wires === "" ? null : Number(wires) } : layerKey === "poi" ? { poiType: poi }
            : layerKey === FRESHWATER_LAYER ? cleanFreshwater(water) : undefined,
        });
      } catch (err: any) {
        toast.error(err.message);
      } finally {
        setSaving(false);
      }
    }}>
      <h2 className="font-semibold">{asPaddock ? (target ? "Outline for this paddock" : "New paddock") : layerKey === "assets" && asset ? `New ${assetTypeOf(asset)?.label.toLowerCase()}` : `New ${pending.kind}`}</h2>
      <p className="text-sm tabular-nums">{area != null ? `${area.toFixed(3)} ha` : length != null ? fmtM(length) : ""}{pending.kind === "circle" ? ` · ${Math.round(pending.radiusM ?? 0)} m radius` : ""}</p>
      {asPaddock && !target ? (
        <>
          <div className="space-y-1"><Label htmlFor="pd-name">Paddock name</Label><Input id="pd-name" autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Back flat" /></div>
          <div className="space-y-1"><Label htmlFor="pd-num">Number</Label><Input id="pd-num" type="number" inputMode="numeric" value={num} onChange={e => setNum(e.target.value)} /></div>
        </>
      ) : !asPaddock ? (
        <>
          <div className="space-y-1">
            <Label htmlFor="ft-layer">Layer</Label>
            <select id="ft-layer" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={layerId} onChange={e => setLayerId(e.target.value)}>
              {usable.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </div>
          <div className="space-y-1"><Label htmlFor="ft-name">Name</Label><Input id="ft-name" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Bore 2, Race to shed" /></div>
          {layerKey === "assets" && (
            <div className="space-y-1">
              <Label htmlFor="ft-asset">What is it?</Label>
              <select id="ft-asset" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={asset} onChange={e => setAsset(e.target.value)}>
                {assetChoices.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
              </select>
            </div>
          )}
          {layerKey === "poi" && (
            <div className="space-y-1">
              <Label htmlFor="ft-poi">What is it?</Label>
              <select id="ft-poi" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={poi} onChange={e => setPoi(e.target.value)}>
                {POI_TYPES.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}
              </select>
            </div>
          )}
          {layerKey === FRESHWATER_LAYER && (freshwaterChoices(pending.kind).length
            ? <FreshwaterFields kind={pending.kind} value={water} onChange={setWater} idPrefix="ft-fw" />
            : <p className="text-sm text-red-700">Nothing on the freshwater layer is drawn as a {pending.kind}.</p>)}
          {layerKey === "fences" && (
            <div className="grid grid-cols-[1fr_5rem] gap-2">
              <div className="space-y-1"><Label htmlFor="ft-fence-type">Fence type</Label>
                <select id="ft-fence-type" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={fenceType} onChange={e => setFenceType(e.target.value)}>
                  {FENCE_TYPES.map(t => <option key={t}>{t}</option>)}
                </select></div>
              <div className="space-y-1"><Label htmlFor="ft-wires">Wires</Label><Input id="ft-wires" type="number" inputMode="numeric" value={wires} onChange={e => setWires(e.target.value)} /></div>
            </div>
          )}
          <div className="space-y-1"><Label htmlFor="ft-notes">Notes</Label><Textarea id="ft-notes" rows={2} value={notes} onChange={e => setNotes(e.target.value)} /></div>
        </>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" className="bg-pulse-forest hover:bg-pulse-forest-dark" disabled={saving}><Save className="h-4 w-4 mr-1" />{saving ? "Saving…" : "Save"}</Button>
        <Button type="button" variant="outline" onClick={onDiscard}>Discard</Button>
      </div>
    </form>
  );
}

/**
 * A paddock's own colour on the map (kept from Google My Maps on import, or chosen here); clearing
 * it goes back to the paddocks layer's colour
 */
function PaddockColour({ paddock, run }: { paddock: MapState["paddocks"][number]; run: <T>(w: () => Promise<T>, s?: string) => Promise<T | undefined> }) {
  const saved = paddock.mapStyle?.fillColor ?? paddock.mapStyle?.color ?? null;
  const [colour, setColour] = useState(saved);
  useEffect(() => { setColour(saved); }, [paddock.id, saved]);
  // Saved once the picker has settled, not on every step of dragging through colours
  useEffect(() => {
    if (!colour || colour === saved) return;
    const t = setTimeout(() => {
      run(() => farmMap.updatePaddock(paddock.id, { mapStyle: { ...(paddock.mapStyle ?? {}), color: colour, fillColor: colour, fillOpacity: paddock.mapStyle?.fillOpacity ?? 0.3 } }), "Colour saved");
    }, 600);
    return () => clearTimeout(t);
  }, [colour]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground">Colour on the map</span>
      <input type="color" className="h-7 w-9 cursor-pointer rounded border bg-background p-0.5" value={colour ?? "#ffffff"} onChange={e => setColour(e.target.value.toLowerCase())} aria-label={`Colour for ${paddock.name}`} />
      {saved
        ? <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => run(() => farmMap.updatePaddock(paddock.id, { mapStyle: null }), "Back to the layer's colour")}>Use the layer's colour</Button>
        : <span className="text-xs text-muted-foreground">(the paddocks layer's)</span>}
    </div>
  );
}

function PaddockPanel({ paddock, canEdit, locked, range, onEdit, onSplit, onMerge, onDraw, run, onArchived, canRecord, onAddJob, onOpenJob }: {
  paddock: MapState["paddocks"][number]; canEdit: boolean; locked: boolean; range: { from: string; to: string };
  onEdit: () => void; onSplit: () => void; onMerge: () => void; onDraw: () => void;
  run: <T>(w: () => Promise<T>, s?: string) => Promise<T | undefined>; onArchived: () => void;
  canRecord: boolean; onAddJob: (activity: Activity) => void; onOpenJob: (id: string) => void;
}) {
  const { data: paddockJobs = [] } = useQuery<JobSummary[]>({
    queryKey: [...JOBS_KEY, "paddock", paddock.id, range.from, range.to],
    queryFn: () => jobsApi.list({ pastureId: paddock.id, from: range.from, to: range.to }),
  });
  // Filter the paddock's history by activity, or by product, contractor or target
  const [jobFilter, setJobFilter] = useState<{ activity: string; text: string }>({ activity: "", text: "" });
  const shownJobs = paddockJobs.filter(j => (!jobFilter.activity || j.activity === jobFilter.activity)
    && (!jobFilter.text || `${j.products ?? ""} ${j.contractor ?? ""} ${j.target ?? ""} ${j.title ?? ""}`.toLowerCase().includes(jobFilter.text.toLowerCase())));
  // Totals for the paddock over these dates (staff only: the report isn't shared with contractors)
  const { data: totals } = useQuery({
    queryKey: ["/api/activity-reports", "paddock", paddock.id, range.from, range.to],
    queryFn: () => jobsApi.report({ from: range.from, to: range.to, pastureId: paddock.id }),
    enabled: canRecord,
  });
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(paddock.name);
  const [num, setNum] = useState(paddock.paddockNumber != null ? String(paddock.paddockNumber) : "");
  useEffect(() => { setName(paddock.name); setNum(paddock.paddockNumber != null ? String(paddock.paddockNumber) : ""); setRenaming(false); }, [paddock.id, paddock.name, paddock.paddockNumber]);
  const { data: history = [] } = useQuery<BoundaryVersion[]>({ queryKey: ["/api/farm-map/history", paddock.id, paddock.boundaryId], queryFn: () => farmMap.history(paddock.id) });
  const { data: activity = [] } = useQuery<any[]>({
    queryKey: ["/api/records", "paddock", paddock.id, range.from, range.to],
    queryFn: async () => {
      const res = await fetch(`/api/records?pastureId=${paddock.id}&from=${new Date(range.from).toISOString()}&to=${new Date(`${range.to}T23:59:59`).toISOString()}&limit=50`, { credentials: "include" });
      return res.ok ? res.json() : [];
    },
  });
  const editable = canEdit && !locked;
  return (
    <div className="space-y-3">
      {renaming ? (
        <form className="space-y-2" onSubmit={async e => {
          e.preventDefault();
          const ok = await run(() => farmMap.updatePaddock(paddock.id, { name: name.trim(), paddockNumber: num === "" ? null : Number(num) }), "Paddock renamed");
          if (ok !== undefined) setRenaming(false);
        }}>
          <Input value={name} onChange={e => setName(e.target.value)} aria-label="Paddock name" />
          <Input type="number" value={num} onChange={e => setNum(e.target.value)} placeholder="Number" aria-label="Paddock number" />
          <div className="flex gap-2"><Button type="submit" size="sm">Save</Button><Button type="button" size="sm" variant="outline" onClick={() => setRenaming(false)}>Cancel</Button></div>
        </form>
      ) : (
        <div className="flex items-start justify-between gap-2">
          <div>
            <p className="text-xs uppercase tracking-wide text-muted-foreground">Paddock {paddock.paddockNumber ?? ""}</p>
            <h2 className="text-lg font-semibold">{paddock.name}</h2>
          </div>
          {canEdit && <Button size="sm" variant="ghost" onClick={() => setRenaming(true)} aria-label="Rename"><Pencil className="h-4 w-4" /></Button>}
        </div>
      )}
      {canEdit && <PaddockColour paddock={paddock} run={run} />}
      <RestrictionWarning pastureIds={[paddock.id]} kind="grazing,harvest" compact />
      <AreaBreakdownPanel pastureId={paddock.id} hasBoundary={!!paddock.geometry} />
      <dl className="grid grid-cols-2 gap-1 text-sm">
        <dt className="text-muted-foreground">Mapped area</dt><dd className="font-semibold tabular-nums">{fmtHa(paddock.areaHa)}</dd>
        <dt className="text-muted-foreground">Recorded area</dt><dd className="tabular-nums">{fmtHa(paddock.recordedAreaHa)}</dd>
      </dl>
      {editable && (
        <div className="flex flex-wrap gap-2">
          {paddock.geometry ? (
            <>
              <Button size="sm" variant="outline" onClick={onEdit}><Pencil className="h-4 w-4 mr-1" />Edit boundary</Button>
              <Button size="sm" variant="outline" onClick={onSplit}><Scissors className="h-4 w-4 mr-1" />Split</Button>
              <Button size="sm" variant="outline" onClick={onMerge}><Merge className="h-4 w-4 mr-1" />Merge</Button>
            </>
          ) : (
            <Button size="sm" variant="outline" onClick={onDraw}><Square className="h-4 w-4 mr-1" />Draw outline</Button>
          )}
          <Button size="sm" variant="ghost" className="text-red-700" onClick={async () => {
            if (!window.confirm(`Archive ${paddock.name}? It leaves the map, but its records and boundary history are kept.`)) return;
            const ok = await run(() => farmMap.archivePaddock(paddock.id), `${paddock.name} archived`);
            if (ok !== undefined) onArchived();
          }}><Trash2 className="h-4 w-4 mr-1" />Archive</Button>
        </div>
      )}
      {canEdit && locked && <p className="text-xs text-muted-foreground flex items-center gap-1"><Lock className="h-3 w-3" />Paddocks are locked. Unlock the layer to change them.</p>}
      {canRecord && (
        <div className="flex flex-wrap gap-2">
          <select className="h-9 rounded-md border bg-pulse-forest text-white px-2 text-sm" value="" aria-label="Add a job here" onChange={e => { if (e.target.value) onAddJob(e.target.value as Activity); }}>
            <option value="">+ Job here…</option>
            {(Object.keys(ACTIVITY_LABELS) as Activity[]).map(a => <option key={a} value={a}>{ACTIVITY_LABELS[a]}</option>)}
          </select>
          <Button size="sm" variant="outline" onClick={() => openNewRecord({ type: "feed_out", pastureIds: [paddock.id] })}>Other record</Button>
        </div>
      )}

      <section className="space-y-1">
        <h3 className="text-sm font-semibold">Jobs</h3>
        {totals && (totals.nutrients.length > 0 || totals.harvest.length > 0 || totals.totals.cost > 0) && (
          <div className="rounded-md border p-2 text-xs space-y-0.5 tabular-nums">
            {totals.nutrients.map((n: any) => (
              <p key={n.paddock}>Nutrients applied: {Object.entries(n.kg).filter(([, v]) => (v as number) > 0).map(([k, v]) => `${k} ${v} kg${n.perHa ? ` (${n.perHa[k]} kg/ha)` : ""}`).join(" · ") || "none counted"}
                {n.notCounted.length > 0 && <span className="text-amber-800"> · not counted: {n.notCounted.join("; ")}</span>}</p>
            ))}
            {totals.harvest.length > 0 && <p>Harvested: {totals.harvest.map((h: any) => `${h.activity} ${h.freshT ?? "?"} t fresh / ${h.dmT ?? "?"} t DM${h.dmBasis === "estimated" || h.freshBasis === "estimated" ? " (est.)" : ""}`).join("; ")}</p>}
            {totals.totals.cost > 0 && <p>Costs (this paddock's share): ${totals.totals.cost.toLocaleString()}</p>}
          </div>
        )}
        {paddockJobs.length > 0 && (
          <div className="grid grid-cols-[7rem_1fr] gap-1">
            <select className="h-8 rounded-md border bg-background px-1 text-xs" value={jobFilter.activity} onChange={e => setJobFilter(f => ({ ...f, activity: e.target.value }))} aria-label="Filter by activity">
              <option value="">All activities</option>
              {(Object.keys(ACTIVITY_LABELS) as Activity[]).map(a => <option key={a} value={a}>{ACTIVITY_LABELS[a]}</option>)}
            </select>
            <Input className="h-8 text-xs" value={jobFilter.text} onChange={e => setJobFilter(f => ({ ...f, text: e.target.value }))} placeholder="Product, contractor or target" aria-label="Filter jobs" />
          </div>
        )}
        {shownJobs.length === 0 ? <p className="text-sm text-muted-foreground">{paddockJobs.length ? "No jobs match." : "None in these dates."}</p> : (
          <ul className="divide-y rounded-md border text-sm">
            {shownJobs.map(j => {
              const mine = (j.lines ?? []).filter(l => l.pastureId === paddock.id);
              return (
                <li key={j.id}>
                  <button className="w-full text-left px-2 py-1.5 hover:bg-muted" onClick={() => onOpenJob(j.id)}>
                    <div className="flex justify-between gap-2"><span className="font-medium">{j.activity === "fertiliser" ? mine.map(l => `${l.product} ${l.rate ?? ""} ${l.rateUnit}`).join(", ") || j.products : `${ACTIVITY_LABELS[j.activity as Activity] ?? j.activity}${j.products ? `: ${j.products}` : ""}`}</span><span className="text-xs text-muted-foreground">{(j.completedAt ?? j.plannedOn ?? "").slice(0, 10)}</span></div>
                    <div className="text-xs text-muted-foreground">{j.status === "completed" ? "Done" : j.status === "cancelled" ? "Cancelled" : "Planned"}{j.target ? ` · for ${j.target}` : ""}{j.contractor ? ` · ${j.contractor}` : ""}{j.dockets ? ` · ${j.dockets} docket${j.dockets === 1 ? "" : "s"}` : ""}
                      {j.restriction?.grazing?.state === "unresolved" && <span className="text-red-700"> · restriction unresolved</span>}
                      {j.restriction?.grazing?.state === "active" && <span className="text-orange-700"> · no grazing until {new Date(j.restriction.grazing.until!).toLocaleDateString()}</span>}
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="space-y-1">
        <h3 className="text-sm font-semibold">Other activity ({range.from} to {range.to})</h3>
        {activity.filter(r => !r.details?.applicationId).length === 0 ? <p className="text-sm text-muted-foreground">Nothing else recorded in these dates.</p> : (
          <ul className="divide-y rounded-md border text-sm">
            {activity.filter(r => !r.details?.applicationId).map(r => (
              <li key={r.id} className="px-2 py-1.5">
                <div className="flex justify-between gap-2"><span className="font-medium">{r.title}</span><span className="text-xs text-muted-foreground">{r.occurredAt.slice(0, 10)}</span></div>
                <div className="text-xs text-muted-foreground">{recordTypeDef(r.type).label}{r.attachments?.length ? ` · ${r.attachments.length} file${r.attachments.length === 1 ? "" : "s"}` : ""}</div>
                {r.attachments?.length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-1">
                    {r.attachments.map((a: any) => (
                      <a key={a.id} href={a.url} target="_blank" rel="noreferrer" className="text-xs underline">{a.fileName ?? a.kind}</a>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-1">
        <h3 className="text-sm font-semibold">Boundary history</h3>
        {history.length === 0 ? <p className="text-sm text-muted-foreground">Not drawn yet.</p> : (
          <ul className="space-y-1 text-xs">
            {history.map(h => (
              <li key={h.id} className={cn("rounded border px-2 py-1", !h.validTo && "border-green-300 bg-green-50 dark:bg-green-950/30")}>
                <span className="font-medium tabular-nums">{fmtHa(h.areaHa)}</span> · {new Date(h.validFrom).toLocaleDateString()}{h.validTo ? ` to ${new Date(h.validTo).toLocaleDateString()}` : " (current)"}
                <div className="text-muted-foreground">{h.note}{h.by ? ` · ${h.by}` : ""}</div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function FeaturePanel({ feature, layers, canEdit, onEdit, run, onDeleted }: {
  feature: MapState["features"][number]; layers: MapLayer[]; canEdit: boolean; onEdit: () => void;
  run: <T>(w: () => Promise<T>, s?: string) => Promise<T | undefined>; onDeleted: () => void;
}) {
  const layer = layers.find(l => l.id === feature.layerId);
  const [name, setName] = useState(feature.name ?? "");
  const [notes, setNotes] = useState(feature.notes ?? "");
  const [layerId, setLayerId] = useState(feature.layerId);
  const isWater = layer?.key === FRESHWATER_LAYER;
  const waterOf = (): FreshwaterValue => ({ ...(feature.properties ?? {}), waterType: feature.properties?.waterType ?? freshwaterChoices(feature.kind)[0]?.key ?? "stream" });
  const [water, setWater] = useState<FreshwaterValue>(waterOf);
  useEffect(() => { setName(feature.name ?? ""); setNotes(feature.notes ?? ""); setLayerId(feature.layerId); setWater(waterOf()); }, [feature.id, feature.version]); // eslint-disable-line react-hooks/exhaustive-deps
  const editable = canEdit && !layer?.locked;
  const waterChanged = isWater && JSON.stringify(cleanFreshwater(water)) !== JSON.stringify(cleanFreshwater(waterOf()));
  const changed = name !== (feature.name ?? "") || notes !== (feature.notes ?? "") || layerId !== feature.layerId || waterChanged;
  return (
    <div className="space-y-3">
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{layer?.name} · {feature.kind}</p>
      {isWater && !editable && feature.properties?.waterType && (
        <p className="text-sm">{[freshwaterType(feature.properties.waterType)?.label,
          STOCK_EXCLUDED.find(x => x.key === feature.properties?.stockExcluded)?.label,
          STREAM_FLOW.find(x => x.key === feature.properties?.flow)?.label,
          CROSSING_TYPES.find(x => x.key === feature.properties?.crossingType)?.label,
          feature.properties.risk ? `${feature.properties.risk} risk` : null,
          feature.properties.plantedOn ? `planted ${feature.properties.plantedOn}` : null].filter(Boolean).join(" · ")}</p>
      )}
      {feature.properties?.fenceType && <p className="text-sm">{feature.properties.fenceType}{feature.properties.wires ? ` · ${feature.properties.wires} wires` : ""}</p>}
      <p className="text-sm font-medium tabular-nums">
        {feature.areaHa != null ? `${Number(feature.areaHa).toFixed(3)} ha` : feature.lengthM != null ? fmtM(Number(feature.lengthM)) : ""}
        {feature.kind === "circle" && feature.radiusM ? ` · ${Math.round(feature.radiusM)} m radius` : ""}
      </p>
      <div className="space-y-1"><Label htmlFor="f-name">Name</Label><Input id="f-name" value={name} disabled={!editable} onChange={e => setName(e.target.value)} /></div>
      <div className="space-y-1">
        <Label htmlFor="f-layer">Layer</Label>
        <select id="f-layer" disabled={!editable} className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={layerId} onChange={e => setLayerId(e.target.value)}>
          {layers.filter(l => l.key !== "paddocks").map(l => <option key={l.id} value={l.id} disabled={l.locked}>{l.name}</option>)}
        </select>
      </div>
      {isWater && editable && layerId === feature.layerId && <FreshwaterFields kind={feature.kind} value={water} onChange={setWater} idPrefix="f-fw" />}
      <div className="space-y-1"><Label htmlFor="f-notes">Notes</Label><Textarea id="f-notes" rows={3} value={notes} disabled={!editable} onChange={e => setNotes(e.target.value)} /></div>
      {editable && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={!changed} onClick={() => run(() => farmMap.updateFeature(feature.id, { name: name || null, notes: notes || null, layerId, version: feature.version, ...(waterChanged ? { properties: { ...(feature.properties ?? {}), ...cleanFreshwater(water) } } : {}) }), "Saved")}><Save className="h-4 w-4 mr-1" />Save</Button>
          <Button size="sm" variant="outline" onClick={onEdit}><Pencil className="h-4 w-4 mr-1" />Edit shape</Button>
          <Button size="sm" variant="ghost" className="text-red-700" onClick={async () => {
            if (!window.confirm(`Delete ${feature.name || "this shape"}?`)) return;
            const ok = await run(() => farmMap.deleteFeature(feature.id), "Deleted");
            if (ok !== undefined) onDeleted();
          }}><Trash2 className="h-4 w-4 mr-1" />Delete</Button>
        </div>
      )}
      {canEdit && layer?.locked && <p className="text-xs text-muted-foreground flex items-center gap-1"><Lock className="h-3 w-3" />{layer.name} is locked.</p>}
    </div>
  );
}

function LeftPanel({ state, canEdit, visible, setVisible, onHidePanel, onSelectPaddock, mapView, basemap, onApplyView, run, onSelectExclusion, onAddExclusion, onOpenPlan, onNewPlan, jobs, canRecord, onOpenJob, onNewJob, onSelectHazard, onImport }: {
  state: MapState; canEdit: boolean; visible: Record<string, boolean>; setVisible: (fn: (v: Record<string, boolean>) => Record<string, boolean>) => void; onHidePanel: () => void;
  onSelectPaddock: (id: string) => void; mapView: { lat: number; lng: number; zoom: number } | null; basemap: string;
  onApplyView: (v: MapState["views"][number]) => void; run: <T>(w: () => Promise<T>, s?: string) => Promise<T | undefined>;
  onSelectExclusion: (id: string) => void; onAddExclusion: () => void; onOpenPlan: (id: string) => void; onNewPlan: () => void;
  jobs: JobSummary[]; canRecord: boolean; onOpenJob: (id: string) => void; onNewJob: (activity: Activity) => void;
  onSelectHazard: (id: string) => void; onImport: (file: MapFile) => void;
}) {
  const [styling, setStyling] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [newLayer, setNewLayer] = useState("");
  const [filter, setFilter] = useState("");
  const [shownOnly, setShownOnly] = useState(true);
  // What goes in an export: everything, or only the layers shown now
  const exportOpts = () => {
    if (!shownOnly) return undefined;
    const byKey = (k: string) => state.layers.find(l => l.key === k);
    return {
      layers: state.layers.filter(l => visible[l.id]).map(l => l.id),
      paddocks: !!visible[byKey("paddocks")?.id ?? ""],
      exclusions: !!visible[byKey("exclusions")?.id ?? ""],
    };
  };
  const fileRef = useRef<HTMLInputElement | null>(null);
  const counts = useMemo(() => {
    const c = new Map<string, number>();
    state.features.forEach(f => c.set(f.layerId, (c.get(f.layerId) ?? 0) + 1));
    const hazardLayer = state.layers.find(l => l.key === "hazards");
    if (hazardLayer) c.set(hazardLayer.id, (state.hazards ?? []).filter(h => h.geometry).length);
    return c;
  }, [state.features, state.hazards, state.layers]);
  const layers = state.layers;
  const move = (i: number, dir: -1 | 1) => {
    const a = layers[i], b = layers[i + dir];
    if (!a || !b) return;
    run(async () => {
      await farmMap.updateLayer(a.id, { sortOrder: b.sortOrder });
      await farmMap.updateLayer(b.id, { sortOrder: a.sortOrder === b.sortOrder ? a.sortOrder + dir : a.sortOrder });
    });
  };
  return (
    <div className="p-3 space-y-5">
      <section className="space-y-2">
        <div className="flex items-center gap-1">
          <h2 className="text-sm font-semibold flex items-center gap-1 flex-1"><Layers className="h-4 w-4" />Layers</h2>
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setVisible(() => Object.fromEntries(layers.map(l => [l.id, false])))}>Hide all</Button>
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setVisible(() => Object.fromEntries(layers.map(l => [l.id, true])))}>Show all</Button>
          <Button size="sm" variant="ghost" className="h-7 w-7 p-0" onClick={onHidePanel} title="Hide this panel" aria-label="Hide the layers panel"><PanelLeftClose className="h-4 w-4" /></Button>
        </div>
        <ul className="space-y-1">
          {layers.map((l, i) => (
            <li key={l.id} className="rounded-md border">
              <div className="flex items-center gap-1 px-1.5 py-1">
                <button className="p-1" onClick={() => setVisible(v => ({ ...v, [l.id]: !v[l.id] }))} aria-label={visible[l.id] ? `Hide ${l.name}` : `Show ${l.name}`} aria-pressed={!!visible[l.id]}>
                  {visible[l.id] ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4 text-muted-foreground" />}
                </button>
                <button className="h-4 w-4 rounded-sm border shrink-0" style={{ backgroundColor: l.style.fillColor, borderColor: l.style.color }} onClick={() => canEdit && setStyling(styling === l.id ? null : l.id)} aria-label={`Style for ${l.name}`} />
                {renaming === l.id ? (
                  <form className="flex-1" onSubmit={async e => { e.preventDefault(); const v = new FormData(e.currentTarget).get("n") as string; await run(() => farmMap.updateLayer(l.id, { name: v }), "Layer renamed"); setRenaming(null); }}>
                    <Input name="n" defaultValue={l.name} className="h-7 text-sm" autoFocus onBlur={() => setRenaming(null)} />
                  </form>
                ) : (
                  <span className={cn("flex-1 text-sm truncate", !visible[l.id] && "text-muted-foreground")} onDoubleClick={() => canEdit && setRenaming(l.id)}>
                    {l.name}{counts.get(l.id) ? <span className="text-xs text-muted-foreground"> ({counts.get(l.id)})</span> : null}
                  </span>
                )}
                {canEdit && (
                  <>
                    <button className="p-1" onClick={() => run(() => farmMap.updateLayer(l.id, { locked: !l.locked }), l.locked ? `${l.name} unlocked` : `${l.name} locked`)} aria-label={l.locked ? `Unlock ${l.name}` : `Lock ${l.name}`}>
                      {l.locked ? <Lock className="h-3.5 w-3.5 text-amber-700" /> : <Unlock className="h-3.5 w-3.5 text-muted-foreground" />}
                    </button>
                    <button className="p-0.5" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move ${l.name} up`}><ArrowUp className="h-3.5 w-3.5" /></button>
                    <button className="p-0.5" onClick={() => move(i, 1)} disabled={i === layers.length - 1} aria-label={`Move ${l.name} down`}><ArrowDown className="h-3.5 w-3.5" /></button>
                  </>
                )}
              </div>
              {styling === l.id && canEdit && (
                <div className="border-t px-2 py-2 space-y-2 text-xs">
                  <label className="flex items-center justify-between gap-2">Outline <input type="color" value={l.style.color} onChange={e => run(() => farmMap.updateLayer(l.id, { style: { color: e.target.value } }))} /></label>
                  <label className="flex items-center justify-between gap-2">Fill <input type="color" value={l.style.fillColor} onChange={e => run(() => farmMap.updateLayer(l.id, { style: { fillColor: e.target.value } }))} /></label>
                  <label className="flex items-center justify-between gap-2">See-through
                    <input type="range" min={0} max={1} step={0.05} defaultValue={l.style.fillOpacity} onMouseUp={e => run(() => farmMap.updateLayer(l.id, { style: { fillOpacity: Number((e.target as HTMLInputElement).value) } }))} onTouchEnd={e => run(() => farmMap.updateLayer(l.id, { style: { fillOpacity: Number((e.target as HTMLInputElement).value) } }))} />
                  </label>
                  <label className="flex items-center justify-between gap-2">Outline width
                    <select value={l.style.weight} onChange={e => run(() => farmMap.updateLayer(l.id, { style: { weight: Number(e.target.value) } }))} className="border rounded px-1">{[1, 2, 3, 4, 6].map(w => <option key={w} value={w}>{w}</option>)}</select>
                  </label>
                  <label className="flex items-center justify-between gap-2">Dashed
                    <input type="checkbox" checked={!!l.style.dashArray} onChange={e => run(() => farmMap.updateLayer(l.id, { style: { dashArray: e.target.checked ? "6 4" : null } }))} />
                  </label>
                  <div className="flex gap-2">
                    <button className="underline" onClick={() => setRenaming(l.id)}>Rename</button>
                    {l.kind === "custom" && <button className="underline text-red-700" onClick={() => window.confirm(`Remove ${l.name}?`) && run(() => farmMap.deleteLayer(l.id), "Layer removed")}>Remove</button>}
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
        {canEdit && (
          <form className="flex gap-1" onSubmit={async e => { e.preventDefault(); if (!newLayer.trim()) return; await run(() => farmMap.createLayer({ name: newLayer.trim() }), "Layer added"); setNewLayer(""); }}>
            <Input className="h-8 text-sm" placeholder="New layer name" value={newLayer} onChange={e => setNewLayer(e.target.value)} />
            <Button size="sm" type="submit" variant="outline"><Plus className="h-4 w-4" /></Button>
          </form>
        )}
        <p className="text-xs text-muted-foreground">Showing and hiding is just for you. Activity layers show records from the dates above.</p>
      </section>

      <HazardsSection hazards={state.hazards ?? []} canManage={canEdit} onSelect={onSelectHazard} />
      <BoundaryAndFences state={state} />
      <ExclusionsSection exclusions={state.exclusions} canEdit={canEdit} onSelect={onSelectExclusion} onAdd={onAddExclusion} />

      <JobsSection jobs={jobs} onOpen={onOpenJob} onNew={onNewJob} canRecord={canRecord} />
      <PlansSection plans={state.plans} canEdit={canEdit} onOpen={onOpenPlan} onNew={onNewPlan} />
      {canEdit && <MapHistory />}

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Paddocks</h2>
        <Input className="h-8 text-sm" placeholder="Filter paddocks" value={filter} onChange={e => setFilter(e.target.value)} />
        <ul className="max-h-64 overflow-y-auto divide-y rounded-md border text-sm">
          {state.paddocks.filter(p => !filter || p.name.toLowerCase().includes(filter.toLowerCase()) || String(p.paddockNumber ?? "") === filter).map(p => (
            <li key={p.id}>
              <button className="w-full text-left px-2 py-1.5 hover:bg-muted flex justify-between gap-2" onClick={() => onSelectPaddock(p.id)}>
                <span>{p.paddockNumber != null ? `${p.paddockNumber} · ` : ""}{p.name}</span>
                <span className="text-xs text-muted-foreground tabular-nums">{p.geometry ? fmtHa(p.areaHa) : "not drawn"}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Saved views</h2>
        {state.views.length === 0 && <p className="text-xs text-muted-foreground">Save where the map is and which layers are on, e.g. "Effluent block".</p>}
        <ul className="space-y-1">
          {state.views.map(v => (
            <li key={v.id} className="flex items-center gap-1">
              <button className="flex-1 text-left text-sm underline" onClick={() => onApplyView(v)}>{v.name}</button>
              <button className="p-1" onClick={() => window.confirm(`Delete view "${v.name}"?`) && run(() => farmMap.deleteView(v.id), "View deleted")} aria-label={`Delete view ${v.name}`}><Minus className="h-3.5 w-3.5" /></button>
            </li>
          ))}
        </ul>
        <Button size="sm" variant="outline" disabled={!mapView} onClick={() => {
          const name = window.prompt("Name for this view");
          if (!name || !mapView) return;
          run(() => farmMap.saveView({ name: name.trim(), lat: mapView.lat, lng: mapView.lng, zoom: mapView.zoom, basemap, layers: visible }), "View saved");
        }}><Save className="h-4 w-4 mr-1" />Save this view</Button>
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Import and export</h2>
        <div className="flex flex-wrap gap-1">
          <Button size="sm" variant="outline" onClick={async () => download(new Blob([JSON.stringify(await farmMap.exportGeoJSON(exportOpts()))], { type: "application/geo+json" }), "farm-map.geojson")}><Download className="h-4 w-4 mr-1" />GeoJSON</Button>
          <Button size="sm" variant="outline" onClick={async () => download(new Blob([toKml(await farmMap.exportGeoJSON(exportOpts()), "Farm map")], { type: "application/vnd.google-earth.kml+xml" }), "farm-map.kml")}><Download className="h-4 w-4 mr-1" />KML</Button>
          <Button size="sm" variant="outline" onClick={async () => download(await toKmz(await farmMap.exportGeoJSON(exportOpts()), "Farm map"), "farm-map.kmz")}><Download className="h-4 w-4 mr-1" />KMZ</Button>
          {canEdit && (
            <>
              <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()}><Upload className="h-4 w-4 mr-1" />Import</Button>
              <input ref={fileRef} type="file" accept=".kml,.kmz,.zip,.gpx,.geojson,.json" className="sr-only" onChange={async e => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                try { onImport(await readMapFile(file)); } catch (err: any) { toast.error(err.message); }
              }} />
            </>
          )}
        </div>
        <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={shownOnly} onChange={e => setShownOnly(e.target.checked)} />Only the layers shown now</label>
        <p className="text-xs text-muted-foreground">Exports are your own boundaries, exclusions and shapes, not the aerial imagery.</p>
        {canEdit && <p className="text-xs text-muted-foreground">Import a Google Earth KML or KMZ, a zipped shapefile, GPX or GeoJSON. You see it on the map before anything is saved.</p>}
        {canEdit && <p className="text-xs text-muted-foreground">Drawn your farm in Google My Maps? Use the map's menu there to export it to KML or KMZ, then import that file here: each of its layers keeps its shapes, names and colours.</p>}
      </section>
    </div>
  );
}

const OTHER_SHAPES = "Shapes not in a layer";

/** The colour most of these shapes were drawn in, if they have one */
function commonColour(items: ImportItem[]): string | null {
  const counts = new Map<string, number>();
  for (const i of items) { const c = i.style?.fillColor ?? i.style?.color; if (c) counts.set(c, (counts.get(c) ?? 0) + 1); }
  return Array.from(counts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

const countLabel = (items: ImportItem[]) => {
  const n = (t: string) => items.filter(i => i.geometry.type.includes(t)).length;
  const parts: [number, string][] = [[n("Polygon"), "area"], [n("LineString"), "line"], [n("Point"), "point"]];
  return parts.filter(([c]) => c > 0).map(([c, w]) => `${c} ${w}${c === 1 ? "" : "s"}`).join(", ");
};

function ImportPanel({ file, state, layers, run, onPreview, onDone }: {
  file: MapFile; state: MapState; layers: MapLayer[]; run: <T>(w: () => Promise<T>, s?: string) => Promise<T | undefined>;
  onPreview: (items: ImportItem[]) => void; onDone: () => void;
}) {
  const polygons = file.items.filter(i => i.geometry.type.includes("Polygon")).length;
  // A file with its own layers (Google My Maps layers, Google Earth folders) goes in layer by layer, as it was drawn
  const [as, setAs] = useState<"drawn" | "paddocks" | "boundary" | "layer">(file.groups.length > 0 ? "drawn" : polygons > 0 ? "paddocks" : "layer");
  const [layerId, setLayerId] = useState(layers.find(l => l.key === "features")?.id ?? "");
  const groupNames = useMemo(() => [...file.groups, ...(file.items.some(i => !i.group) ? [OTHER_SHAPES] : [])], [file]);
  const groupOf = (i: ImportItem) => i.group || OTHER_SHAPES;
  const [dest, setDest] = useState<Record<string, string>>(() => Object.fromEntries(groupNames.map(g => {
    const hasAreas = file.items.some(i => groupOf(i) === g && i.geometry.type.includes("Polygon"));
    const same = layers.find(l => l.name.trim().toLowerCase() === g.trim().toLowerCase() && !["paddocks", "boundary"].includes(l.key));
    return [g, hasAreas && /pad+ock|\bpdk\b/i.test(g) ? "paddocks" : hasAreas && /boundar|parcel|title/i.test(g) ? "boundary" : same ? same.id : "new"];
  })));
  // Where a shape goes: "paddocks", "boundary", "new" (a layer named after its own), "skip", or a layer id
  const destOf = (i: ImportItem) => (as === "drawn" ? dest[groupOf(i)] ?? "skip" : as === "layer" ? layerId : as);
  const [nameField, setNameField] = useState(file.nameField ?? "");
  const [numberField, setNumberField] = useState(file.numberField ?? "");
  // The farmer's changes to each shape: left out, renamed, or matched to another paddock
  const [left, setLeft] = useState<Set<number>>(new Set());
  const [names, setNames] = useState<Record<number, string>>({});
  const [matches, setMatches] = useState<Record<number, string>>({});
  const [result, setResult] = useState<{ name: string | null; fileHa: number; savedHa: number }[] | null>(null);
  const [layerNote, setLayerNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const items = useMemo(() => {
    const named = applyFields(file.items, nameField || null, numberField || null);
    // Shapes going to paddocks are matched to the farm's paddocks by number, then name
    const toPaddocks = named.map((i, n) => ({ i, n })).filter(({ i }) => destOf(i) === "paddocks");
    const paired = new Map(matchPaddocks(toPaddocks.map(x => x.i), state.paddocks).map((m, k) => [toPaddocks[k].n, m.pastureId ?? null]));
    const matched = named.map((i, n) => ({ ...i, pastureId: paired.get(n) ?? null }));
    return matched.map((i, n) => ({
      ...i,
      name: names[n] !== undefined ? names[n] || null : i.name,
      pastureId: destOf(i) !== "paddocks" ? null : matches[n] !== undefined ? matches[n] || null : i.pastureId,
    }));
  }, [file, nameField, numberField, as, names, matches, state.paddocks, dest, layerId]); // eslint-disable-line react-hooks/exhaustive-deps
  const usable = (i: ImportItem) => {
    const d = destOf(i);
    return d === "skip" || !d ? false : d === "paddocks" || d === "boundary" ? i.geometry.type.includes("Polygon") : true;
  };
  const chosen = items.map((i, n) => ({ i, n })).filter(({ i, n }) => usable(i) && !left.has(n));
  useEffect(() => { onPreview(chosen.map(c => c.i)); }, [items, left, as, dest]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onPreview([]), []); // eslint-disable-line react-hooks/exhaustive-deps
  const fileHa = (g: GeoJSON.Geometry) => (g.type.includes("Polygon") ? turf.area(g as any) / 10000 : null);
  const outside = file.items.some(i => {
    const [w, s, e, n] = turf.bbox(i.geometry as any);
    return w < 165 || e > 180 || s < -48 || n > -33;
  });
  const takenBy = (id: string) => chosen.filter(c => c.i.pastureId === id).length;

  // Each of the file's layers to where the farmer chose, in the file's order
  const importDrawn = async () => {
    setBusy(true);
    try { await importEach(); } finally { setBusy(false); }
  };
  const importEach = async () => {
    const saved: { name: string | null; fileHa: number; savedHa: number }[] = [];
    const placed: string[] = [];
    let skipped = 0;
    for (const g of groupNames) {
      const d = dest[g];
      const mine = chosen.filter(c => groupOf(c.i) === g);
      if (!d || d === "skip" || mine.length === 0) continue;
      let target = d === "boundary" ? layers.find(l => l.key === "boundary")?.id : d === "new" ? undefined : d;
      if (d === "new") {
        const made = await run(() => farmMap.createLayer({ name: g.slice(0, 80), ...(commonColour(mine.map(c => c.i)) ? { color: commonColour(mine.map(c => c.i))! } : {}) }));
        if (!made) return;
        target = made.id;
      }
      for (let k = 0; k < mine.length; k += 500) {
        const part = mine.slice(k, k + 500);
        const send = part.map(({ i }) => ({ geometry: i.geometry, name: i.name ?? null, paddockNumber: i.paddockNumber ?? null, pastureId: i.pastureId ?? null, style: i.style ?? null }));
        const r = await run(() => farmMap.importShapes(d === "paddocks" ? { as: "paddocks", items: send } : { as: "layer", layerId: target, items: send }));
        if (!r) return;
        r.skipped.slice(0, 3).forEach(x => toast.error(`${g}: ${x.name ?? "a shape"}: ${x.reason}`));
        skipped += r.skipped.length;
        if (d === "paddocks") saved.push(...r.saved.map(x => ({ name: x.name, fileHa: fileHa(part[x.index].i.geometry) ?? 0, savedHa: x.areaHa ?? 0 })));
      }
      placed.push(`${g} → ${d === "paddocks" ? "paddocks" : d === "boundary" ? "farm boundary" : d === "new" ? `new layer "${g.slice(0, 80)}"` : layers.find(l => l.id === d)?.name ?? "layer"}`);
    }
    onPreview([]);
    toast.success(`Imported ${placed.length} layer${placed.length === 1 ? "" : "s"}${skipped ? `, ${skipped} shape${skipped === 1 ? "" : "s"} skipped` : ""}`);
    setLayerNote(placed.join(" · "));
    setResult(saved);
  };

  if (result) {
    const worst = result.reduce((m, r) => Math.max(m, r.fileHa > 0 ? Math.abs(r.savedHa - r.fileHa) / r.fileHa : 0), 0);
    return (
      <div className="space-y-3 text-sm">
        <h2 className="font-semibold">Imported</h2>
        {result.length > 0 && <p>{result.length} paddock outline{result.length === 1 ? "" : "s"} saved. The largest difference between the area in the file and the area saved is {(worst * 100).toFixed(2)}%.</p>}
        {result.length > 0 && <ul className="max-h-72 overflow-y-auto space-y-0.5 text-xs tabular-nums">
          {result.map((r, n) => <li key={n} className="flex justify-between gap-2"><span>{r.name ?? "(no name)"}</span><span>{r.fileHa.toFixed(2)} ha in file · {r.savedHa.toFixed(2)} ha saved</span></li>)}
        </ul>}
        {layerNote && <p>{layerNote}</p>}
        <Button size="sm" onClick={onDone}>Done</Button>
      </div>
    );
  }
  return (
    <div className="space-y-3 text-sm">
      <h2 className="font-semibold">Import a map</h2>
      <p>{file.items.length} shape{file.items.length === 1 ? "" : "s"} in the file ({polygons} area{polygons === 1 ? "" : "s"}), shown dashed on the map. Nothing is saved until you import.</p>
      {outside && <p className="text-amber-800 text-xs">Some shapes are outside New Zealand. Check the file's coordinate system.</p>}
      <div className="space-y-1">
        {file.groups.length > 0 && <label className="flex items-center gap-2"><input type="radio" checked={as === "drawn"} onChange={() => setAs("drawn")} />As drawn: each of the file's {groupNames.length} layers to its own place</label>}
        <label className="flex items-center gap-2"><input type="radio" checked={as === "paddocks"} disabled={polygons === 0} onChange={() => setAs("paddocks")} />As paddocks</label>
        <label className="flex items-center gap-2"><input type="radio" checked={as === "boundary"} disabled={polygons === 0} onChange={() => setAs("boundary")} />As the farm boundary (e.g. land parcels)</label>
        <label className="flex items-center gap-2"><input type="radio" checked={as === "layer"} onChange={() => setAs("layer")} />Onto a layer</label>
        {as === "layer" && (
          <select className="h-8 w-full rounded-md border bg-background px-2" value={layerId} onChange={e => setLayerId(e.target.value)} aria-label="Layer">
            {layers.filter(l => !["paddocks", "boundary"].includes(l.key)).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        )}
      </div>
      {as === "drawn" && (
        <div className="rounded-md border divide-y">
          {groupNames.map(g => {
            const inGroup = file.items.filter(i => groupOf(i) === g);
            const areas = inGroup.filter(i => i.geometry.type.includes("Polygon")).length;
            const colour = commonColour(inGroup);
            return (
              <div key={g} className="p-2 space-y-1">
                <div className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-sm border shrink-0" style={{ background: colour ?? "transparent" }} />
                  <span className="font-medium truncate flex-1">{g}</span>
                  <span className="text-xs text-muted-foreground whitespace-nowrap">{countLabel(inGroup)}</span>
                </div>
                <select className="h-8 w-full rounded-md border bg-background px-2 text-xs" aria-label={`Where ${g} goes`} value={dest[g] ?? "skip"} onChange={e => { setDest(d => ({ ...d, [g]: e.target.value })); setMatches({}); }}>
                  {areas > 0 && <option value="paddocks">Paddocks</option>}
                  {areas > 0 && <option value="boundary">Farm boundary</option>}
                  <option value="new">New layer "{g.slice(0, 80)}"</option>
                  {layers.filter(l => !["paddocks", "boundary"].includes(l.key)).map(l => <option key={l.id} value={l.id}>Onto {l.name}</option>)}
                  <option value="skip">Leave out</option>
                </select>
                {(dest[g] === "paddocks" || dest[g] === "boundary") && areas < inGroup.length && (
                  <p className="text-xs text-muted-foreground">Only its areas go in; its {inGroup.length - areas} line{inGroup.length - areas === 1 ? "" : "s"} or point{inGroup.length - areas === 1 ? "" : "s"} are left out.</p>
                )}
              </div>
            );
          })}
        </div>
      )}
      {file.fields.length > 0 && (
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1"><Label htmlFor="imp-name">Names from</Label>
            <select id="imp-name" className="h-8 w-full rounded-md border bg-background px-2" value={nameField} onChange={e => { setNameField(e.target.value); setNames({}); setMatches({}); }}>
              <option value="">(none)</option>{file.fields.map(f => <option key={f} value={f}>{f}</option>)}
            </select></div>
          {(as === "paddocks" || (as === "drawn" && Object.values(dest).includes("paddocks"))) && <div className="space-y-1"><Label htmlFor="imp-num">Numbers from</Label>
            <select id="imp-num" className="h-8 w-full rounded-md border bg-background px-2" value={numberField} onChange={e => { setNumberField(e.target.value); setMatches({}); }}>
              <option value="">(none)</option>{file.fields.map(f => <option key={f} value={f}>{f}</option>)}
            </select></div>}
        </div>
      )}
      <ul className="max-h-[45vh] overflow-y-auto divide-y rounded-md border">
        {items.map((i, n) => {
          if (!usable(i)) return null;
          const ha = fileHa(i.geometry);
          return (
            <li key={n} className="p-2 space-y-1">
              <div className="flex items-center gap-2">
                <input type="checkbox" checked={!left.has(n)} aria-label="Include" onChange={e => setLeft(prev => { const next = new Set(prev); if (e.target.checked) next.delete(n); else next.add(n); return next; })} />
                <Input className="h-8" value={i.name ?? ""} placeholder="(no name)" onChange={e => setNames(prev => ({ ...prev, [n]: e.target.value }))} />
                <span className="text-xs tabular-nums whitespace-nowrap text-muted-foreground">{as === "drawn" ? `${groupOf(i)} · ` : ""}{ha != null ? `${ha.toFixed(2)} ha` : i.geometry.type}</span>
              </div>
              {destOf(i) === "paddocks" && (
                <select className={cn("h-8 w-full rounded-md border bg-background px-2 text-xs", i.pastureId && takenBy(i.pastureId) > 1 && "border-red-500")} value={i.pastureId ?? ""}
                  onChange={e => setMatches(prev => ({ ...prev, [n]: e.target.value }))} aria-label="Paddock">
                  <option value="">New paddock</option>
                  {state.paddocks.map(p => <option key={p.id} value={p.id}>Outline for {p.paddockNumber != null ? `${p.paddockNumber} ` : ""}{p.name}{p.geometry ? " (replaces its outline)" : ""}</option>)}
                </select>
              )}
            </li>
          );
        })}
      </ul>
      {chosen.some(c => c.i.pastureId && takenBy(c.i.pastureId) > 1) && <p className="text-xs text-red-700">Two shapes are matched to the same paddock.</p>}
      <div className="flex gap-2">
        <Button size="sm" className="bg-pulse-forest hover:bg-pulse-forest-dark" disabled={busy || chosen.length === 0 || chosen.some(c => c.i.pastureId && takenBy(c.i.pastureId) > 1)} onClick={async () => {
          if (as === "drawn") return importDrawn();
          const layer = as === "boundary" ? layers.find(l => l.key === "boundary")?.id : layerId;
          const send = chosen.map(({ i }) => ({ geometry: i.geometry, name: i.name ?? null, paddockNumber: i.paddockNumber ?? null, pastureId: i.pastureId ?? null, style: i.style ?? null }));
          const r = await run(() => farmMap.importShapes({ as: as === "paddocks" ? "paddocks" : "layer", layerId: as === "paddocks" ? undefined : layer, items: send }));
          if (!r) return;
          r.skipped.slice(0, 3).forEach(s => toast.error(`${s.name ?? "A shape"}: ${s.reason}`));
          if (as === "paddocks") {
            toast.success(`${r.created} new paddock${r.created === 1 ? "" : "s"}${r.updated ? `, ${r.updated} outline${r.updated === 1 ? "" : "s"} updated` : ""}${r.skipped.length ? `, ${r.skipped.length} skipped` : ""}`);
            onPreview([]);
            setResult(r.saved.map(s => ({ name: s.name, fileHa: fileHa(chosen[s.index].i.geometry) ?? 0, savedHa: s.areaHa ?? 0 })));
          } else {
            toast.success(`Imported ${r.created}${r.skipped.length ? `, skipped ${r.skipped.length}` : ""}`);
            onDone();
          }
        }}>{busy ? "Importing…" : `Import ${chosen.length}`}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={onDone}>Cancel</Button>
      </div>
    </div>
  );
}
