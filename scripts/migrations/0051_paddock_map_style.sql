-- A paddock's own colours on the farm map.
--
-- A farm drawn in Google My Maps or Google Earth gives each paddock the colours the farmer chose.
-- Importing it keeps them here, and the farmer can set or clear them on the paddock. Paddocks
-- without one are drawn in the paddocks layer's colour, as before. "Colour paddocks by..." on the
-- map still draws over them.
--
-- Shape: {"color": "#rrggbb", "fillColor": "#rrggbb", "fillOpacity": 0-1, "weight": number, "opacity": 0-1}

ALTER TABLE pastures ADD COLUMN IF NOT EXISTS map_style jsonb
  CHECK (map_style IS NULL OR jsonb_typeof(map_style) = 'object');
