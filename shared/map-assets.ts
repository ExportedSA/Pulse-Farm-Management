// Farm assets on the map (build guide M1): the kinds of thing, how each is drawn, and its icon.
// Stored as map features with an asset type (migration 0042), on the "Farm assets" layer.

export const ASSET_TYPES = [
  { key: 'trough', label: 'Trough', mark: 'T', colour: '#1971c2', shapes: ['point'] },
  { key: 'gate', label: 'Gate', mark: 'G', colour: '#495057', shapes: ['point'] },
  { key: 'culvert', label: 'Culvert', mark: 'CU', colour: '#5f3dc4', shapes: ['point', 'line'] },
  { key: 'bridge', label: 'Bridge', mark: 'BR', colour: '#7950f2', shapes: ['point', 'line'] },
  { key: 'bore', label: 'Bore', mark: 'B', colour: '#0c8599', shapes: ['point'] },
  { key: 'shed', label: 'Shed', mark: 'SH', colour: '#862e9c', shapes: ['point', 'polygon'] },
  { key: 'effluent_pond', label: 'Effluent pond', mark: 'EP', colour: '#a87d10', shapes: ['point', 'polygon'] },
  { key: 'water_line', label: 'Water line', mark: 'W', colour: '#228be6', shapes: ['line'] },
] as const;

export type AssetType = (typeof ASSET_TYPES)[number]['key'];
export type AssetShape = 'point' | 'line' | 'polygon';

export const ASSET_KEYS = ASSET_TYPES.map(t => t.key) as [AssetType, ...AssetType[]];

export const assetType = (key: string | null | undefined) => ASSET_TYPES.find(t => t.key === key) ?? null;

// The layer assets are drawn on
export const ASSETS_LAYER = 'assets';

// Equipment placed on the map is drawn with this icon
export const EQUIPMENT_MARK = { mark: 'EQ', colour: '#e8590c' } as const;
