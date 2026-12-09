import type { Point2D } from '../../types/sketch';
import {
  type FontGlyphDefinition,
  ensureWinding,
  sanitizeClosedPolygon,
  makeRect,
  makeEllipsePoly,
  makeStadiumRect,
  makeHollowEllipseGlyph,
  makeOpenArcBand,
  glyphFromPolys,
} from './glyphPolygonPrimitives';

export function populateBuiltinGlyphsPartB(
  table: Record<string, FontGlyphDefinition>,
  T: number,
  T2: number
): void {
  table['Y'] = glyphFromPolys(0.76, {
    pts: [
      { x: 0.25, y: 0.0 },
      { x: 0.39, y: 0.0 },
      { x: 0.39, y: 0.44 },
      { x: 0.64, y: 1.0 },
      { x: 0.48, y: 1.0 },
      { x: 0.32, y: 0.61 },
      { x: 0.16, y: 1.0 },
      { x: 0.0, y: 1.0 },
      { x: 0.25, y: 0.44 },
    ],
  });

  table['Z'] = glyphFromPolys(0.76, {
    pts: [
      { x: 0.02, y: 0.0 },
      { x: 0.63, y: 0.0 },
      { x: 0.63, y: 0.13 },
      { x: 0.20, y: 0.13 },
      { x: 0.62, y: 0.87 },
      { x: 0.62, y: 1.0 },
      { x: 0.04, y: 1.0 },
      { x: 0.04, y: 0.87 },
      { x: 0.45, y: 0.87 },
      { x: 0.02, y: 0.13 },
    ],
  });

  // Lowercase Letters a - z (x-height ~0.72, descender -0.20, strict non-intersecting closed contours)
  table['a'] = glyphFromPolys(
    0.68,
    {
      pts: [
        { x: 0.04, y: 0.16 },
        { x: 0.14, y: 0.02 },
        { x: 0.30, y: 0.0 },
        { x: 0.43, y: 0.07 },
        { x: 0.45, y: 0.0 },
        { x: 0.57, y: 0.0 },
        { x: 0.57, y: 0.55 },
        { x: 0.50, y: 0.69 },
        { x: 0.32, y: 0.74 },
        { x: 0.14, y: 0.70 },
        { x: 0.06, y: 0.58 },
        { x: 0.17, y: 0.53 },
        { x: 0.24, y: 0.62 },
        { x: 0.34, y: 0.63 },
        { x: 0.43, y: 0.57 },
        { x: 0.44, y: 0.44 },
        { x: 0.20, y: 0.42 },
        { x: 0.06, y: 0.33 },
      ],
      ccw: true,
    },
    {
      pts: makeStadiumRect(0.16, 0.11, 0.27, 0.21, 0.08, false, 2),
      ccw: false,
    }
  );

  table['b'] = glyphFromPolys(
    0.70,
    {
      pts: [
        { x: 0.02, y: 0.0 },
        { x: 0.14, y: 0.0 },
        { x: 0.15, y: 0.06 },
        { x: 0.27, y: 0.0 },
        { x: 0.42, y: 0.02 },
        { x: 0.54, y: 0.15 },
        { x: 0.57, y: 0.36 },
        { x: 0.54, y: 0.57 },
        { x: 0.42, y: 0.70 },
        { x: 0.27, y: 0.72 },
        { x: 0.15, y: 0.65 },
        { x: 0.15, y: 1.0 },
        { x: 0.02, y: 1.0 },
      ],
      ccw: true,
    },
    {
      pts: makeEllipsePoly(0.30, 0.36, 0.14, 0.23, 12, false),
      ccw: false,
    }
  );

  table['c'] = {
    advanceWidth: 0.62,
    contours: [makeOpenArcBand(0.30, 0.36, 0.28, 0.36, 0.16, 0.24, 38, 322, 14)],
  };

  table['d'] = glyphFromPolys(
    0.70,
    {
      pts: [
        { x: 0.44, y: 1.0 },
        { x: 0.57, y: 1.0 },
        { x: 0.57, y: 0.0 },
        { x: 0.45, y: 0.0 },
        { x: 0.44, y: 0.06 },
        { x: 0.32, y: 0.0 },
        { x: 0.17, y: 0.02 },
        { x: 0.05, y: 0.15 },
        { x: 0.02, y: 0.36 },
        { x: 0.05, y: 0.57 },
        { x: 0.17, y: 0.70 },
        { x: 0.32, y: 0.72 },
        { x: 0.44, y: 0.65 },
      ],
      ccw: true,
    },
    {
      pts: makeEllipsePoly(0.29, 0.36, 0.14, 0.23, 12, false),
      ccw: false,
    }
  );

  table['e'] = glyphFromPolys(
    0.66,
    {
      pts: [
        { x: 0.14, y: 0.04 },
        { x: 0.32, y: 0.0 },
        { x: 0.48, y: 0.06 },
        { x: 0.54, y: 0.15 },
        { x: 0.43, y: 0.22 },
        { x: 0.36, y: 0.14 },
        { x: 0.24, y: 0.13 },
        { x: 0.16, y: 0.21 },
        { x: 0.14, y: 0.31 },
        { x: 0.56, y: 0.31 },
        { x: 0.57, y: 0.45 },
        { x: 0.50, y: 0.64 },
        { x: 0.32, y: 0.72 },
        { x: 0.13, y: 0.66 },
        { x: 0.03, y: 0.47 },
        { x: 0.02, y: 0.24 },
      ],
      ccw: true,
    },
    {
      pts: [
        { x: 0.15, y: 0.43 },
        { x: 0.18, y: 0.55 },
        { x: 0.30, y: 0.60 },
        { x: 0.42, y: 0.55 },
        { x: 0.44, y: 0.43 },
      ],
      ccw: false,
    }
  );

  table['f'] = glyphFromPolys(0.46, {
    pts: [
      { x: 0.10, y: 0.0 },
      { x: 0.22, y: 0.0 },
      { x: 0.22, y: 0.58 },
      { x: 0.36, y: 0.58 },
      { x: 0.36, y: 0.70 },
      { x: 0.22, y: 0.70 },
      { x: 0.22, y: 0.82 },
      { x: 0.27, y: 0.88 },
      { x: 0.38, y: 0.88 },
      { x: 0.38, y: 1.0 },
      { x: 0.23, y: 1.0 },
      { x: 0.12, y: 0.93 },
      { x: 0.10, y: 0.81 },
      { x: 0.10, y: 0.70 },
      { x: 0.02, y: 0.70 },
      { x: 0.02, y: 0.58 },
      { x: 0.10, y: 0.58 },
    ],
  });

  table['g'] = glyphFromPolys(
    0.70,
    {
      pts: [
        { x: 0.06, y: -0.11 },
        { x: 0.18, y: -0.20 },
        { x: 0.38, y: -0.20 },
        { x: 0.52, y: -0.10 },
        { x: 0.57, y: 0.06 },
        { x: 0.57, y: 0.70 },
        { x: 0.45, y: 0.70 },
        { x: 0.44, y: 0.64 },
        { x: 0.31, y: 0.72 },
        { x: 0.15, y: 0.68 },
        { x: 0.04, y: 0.52 },
        { x: 0.02, y: 0.32 },
        { x: 0.07, y: 0.13 },
        { x: 0.20, y: 0.02 },
        { x: 0.35, y: 0.0 },
        { x: 0.45, y: 0.06 },
        { x: 0.44, y: -0.04 },
        { x: 0.35, y: -0.09 },
        { x: 0.21, y: -0.08 },
        { x: 0.14, y: -0.04 },
      ],
      ccw: true,
    },
    {
      pts: makeEllipsePoly(0.30, 0.36, 0.14, 0.22, 12, false),
      ccw: false,
    }
  );

  table['h'] = glyphFromPolys(0.68, {
    pts: [
      { x: 0.02, y: 0.0 },
      { x: 0.15, y: 0.0 },
      { x: 0.15, y: 0.46 },
      { x: 0.24, y: 0.58 },
      { x: 0.36, y: 0.59 },
      { x: 0.43, y: 0.50 },
      { x: 0.43, y: 0.0 },
      { x: 0.56, y: 0.0 },
      { x: 0.56, y: 0.52 },
      { x: 0.49, y: 0.68 },
      { x: 0.33, y: 0.72 },
      { x: 0.15, y: 0.62 },
      { x: 0.15, y: 1.0 },
      { x: 0.02, y: 1.0 },
    ],
  });

  table['i'] = glyphFromPolys(
    0.34,
    { pts: makeRect(0.05, 0.0, 0.13, 0.70, true), ccw: true },
    { pts: makeRect(0.05, 0.84, 0.13, 0.14, true), ccw: true }
  );

  table['j'] = glyphFromPolys(
    0.38,
    {
      pts: [
        { x: 0.0, y: -0.18 },
        { x: 0.16, y: -0.20 },
        { x: 0.26, y: -0.10 },
        { x: 0.28, y: 0.70 },
        { x: 0.15, y: 0.70 },
        { x: 0.14, y: -0.05 },
        { x: 0.05, y: -0.09 },
      ],
      ccw: true,
    },
    { pts: makeRect(0.15, 0.84, 0.13, 0.14, true), ccw: true }
  );

  table['k'] = glyphFromPolys(0.64, {
    pts: [
      { x: 0.02, y: 0.0 },
      { x: 0.15, y: 0.0 },
      { x: 0.15, y: 0.26 },
      { x: 0.24, y: 0.35 },
      { x: 0.42, y: 0.0 },
      { x: 0.56, y: 0.0 },
      { x: 0.34, y: 0.42 },
      { x: 0.54, y: 0.70 },
      { x: 0.39, y: 0.70 },
      { x: 0.15, y: 0.41 },
      { x: 0.15, y: 1.0 },
      { x: 0.02, y: 1.0 },
    ],
  });

  table['l'] = { advanceWidth: 0.34, contours: [makeRect(0.05, 0.0, 0.13, 1.0, true)] };

  table['m'] = glyphFromPolys(0.96, {
    pts: [
      { x: 0.02, y: 0.0 },
      { x: 0.14, y: 0.0 },
      { x: 0.14, y: 0.48 },
      { x: 0.22, y: 0.58 },
      { x: 0.32, y: 0.58 },
      { x: 0.38, y: 0.48 },
      { x: 0.38, y: 0.0 },
      { x: 0.50, y: 0.0 },
      { x: 0.50, y: 0.48 },
      { x: 0.58, y: 0.58 },
      { x: 0.68, y: 0.58 },
      { x: 0.74, y: 0.48 },
      { x: 0.74, y: 0.0 },
      { x: 0.86, y: 0.0 },
      { x: 0.86, y: 0.52 },
      { x: 0.78, y: 0.69 },
      { x: 0.63, y: 0.72 },
      { x: 0.48, y: 0.64 },
      { x: 0.35, y: 0.72 },
      { x: 0.20, y: 0.68 },
      { x: 0.14, y: 0.61 },
      { x: 0.13, y: 0.70 },
      { x: 0.02, y: 0.70 },
    ],
  });

  table['n'] = glyphFromPolys(0.68, {
    pts: [
      { x: 0.02, y: 0.0 },
      { x: 0.15, y: 0.0 },
      { x: 0.15, y: 0.46 },
      { x: 0.24, y: 0.58 },
      { x: 0.36, y: 0.59 },
      { x: 0.43, y: 0.50 },
      { x: 0.43, y: 0.0 },
      { x: 0.56, y: 0.0 },
      { x: 0.56, y: 0.52 },
      { x: 0.49, y: 0.68 },
      { x: 0.33, y: 0.72 },
      { x: 0.15, y: 0.62 },
      { x: 0.14, y: 0.70 },
      { x: 0.02, y: 0.70 },
    ],
  });

  table['o'] = makeHollowEllipseGlyph(0.70, 0.30, 0.36, 0.28, 0.36, 0.16, 0.24, 14);

  table['p'] = glyphFromPolys(
    0.70,
    {
      pts: [
        { x: 0.02, y: -0.20 },
        { x: 0.14, y: -0.20 },
        { x: 0.15, y: 0.06 },
        { x: 0.27, y: 0.0 },
        { x: 0.42, y: 0.02 },
        { x: 0.54, y: 0.15 },
        { x: 0.57, y: 0.36 },
        { x: 0.54, y: 0.57 },
        { x: 0.42, y: 0.70 },
        { x: 0.27, y: 0.72 },
        { x: 0.15, y: 0.65 },
        { x: 0.14, y: 0.70 },
        { x: 0.02, y: 0.70 },
      ],
      ccw: true,
    },
    {
      pts: makeEllipsePoly(0.30, 0.36, 0.14, 0.23, 12, false),
      ccw: false,
    }
  );

  table['q'] = glyphFromPolys(
    0.70,
    {
      pts: [
        { x: 0.44, y: -0.20 },
        { x: 0.57, y: -0.20 },
        { x: 0.57, y: 0.70 },
        { x: 0.45, y: 0.70 },
        { x: 0.44, y: 0.65 },
        { x: 0.32, y: 0.72 },
        { x: 0.17, y: 0.70 },
        { x: 0.05, y: 0.57 },
        { x: 0.02, y: 0.36 },
        { x: 0.05, y: 0.15 },
        { x: 0.17, y: 0.02 },
        { x: 0.32, y: 0.0 },
        { x: 0.44, y: 0.06 },
      ],
      ccw: true,
    },
    {
      pts: makeEllipsePoly(0.29, 0.36, 0.14, 0.23, 12, false),
      ccw: false,
    }
  );

  table['r'] = glyphFromPolys(0.46, {
    pts: [
      { x: 0.02, y: 0.0 },
      { x: 0.15, y: 0.0 },
      { x: 0.15, y: 0.46 },
      { x: 0.22, y: 0.58 },
      { x: 0.35, y: 0.58 },
      { x: 0.38, y: 0.70 },
      { x: 0.24, y: 0.72 },
      { x: 0.15, y: 0.61 },
      { x: 0.14, y: 0.70 },
      { x: 0.02, y: 0.70 },
    ],
  });

  table['s'] = glyphFromPolys(0.62, {
    pts: [
      { x: 0.02, y: 0.12 },
      { x: 0.16, y: 0.02 },
      { x: 0.32, y: 0.0 },
      { x: 0.47, y: 0.06 },
      { x: 0.52, y: 0.21 },
      { x: 0.48, y: 0.34 },
      { x: 0.35, y: 0.40 },
      { x: 0.19, y: 0.45 },
      { x: 0.15, y: 0.53 },
      { x: 0.22, y: 0.61 },
      { x: 0.34, y: 0.61 },
      { x: 0.41, y: 0.56 },
      { x: 0.50, y: 0.62 },
      { x: 0.42, y: 0.71 },
      { x: 0.26, y: 0.72 },
      { x: 0.10, y: 0.67 },
      { x: 0.03, y: 0.54 },
      { x: 0.06, y: 0.40 },
      { x: 0.18, y: 0.33 },
      { x: 0.35, y: 0.28 },
      { x: 0.39, y: 0.20 },
      { x: 0.35, y: 0.12 },
      { x: 0.22, y: 0.11 },
      { x: 0.12, y: 0.17 },
    ],
  });

  table['t'] = glyphFromPolys(0.46, {
    pts: [
      { x: 0.10, y: 0.12 },
      { x: 0.18, y: 0.01 },
      { x: 0.34, y: 0.0 },
      { x: 0.34, y: 0.12 },
      { x: 0.23, y: 0.12 },
      { x: 0.22, y: 0.58 },
      { x: 0.35, y: 0.58 },
      { x: 0.35, y: 0.70 },
      { x: 0.22, y: 0.70 },
      { x: 0.22, y: 0.90 },
      { x: 0.10, y: 0.90 },
      { x: 0.10, y: 0.70 },
      { x: 0.01, y: 0.70 },
      { x: 0.01, y: 0.58 },
      { x: 0.10, y: 0.58 },
    ],
  });

  table['u'] = glyphFromPolys(0.68, {
    pts: [
      { x: 0.02, y: 0.70 },
      { x: 0.02, y: 0.18 },
      { x: 0.10, y: 0.04 },
      { x: 0.25, y: 0.0 },
      { x: 0.42, y: 0.08 },
      { x: 0.44, y: 0.0 },
      { x: 0.56, y: 0.0 },
      { x: 0.56, y: 0.70 },
      { x: 0.43, y: 0.70 },
      { x: 0.43, y: 0.24 },
      { x: 0.35, y: 0.13 },
      { x: 0.22, y: 0.13 },
      { x: 0.15, y: 0.22 },
      { x: 0.15, y: 0.70 },
    ],
  });

  table['v'] = glyphFromPolys(0.64, {
    pts: [
      { x: 0.21, y: 0.0 },
      { x: 0.34, y: 0.0 },
      { x: 0.54, y: 0.70 },
      { x: 0.40, y: 0.70 },
      { x: 0.27, y: 0.19 },
      { x: 0.14, y: 0.70 },
      { x: 0.0, y: 0.70 },
    ],
  });

  table['w'] = glyphFromPolys(0.84, {
    pts: [
      { x: 0.13, y: 0.0 },
      { x: 0.25, y: 0.0 },
      { x: 0.36, y: 0.46 },
      { x: 0.48, y: 0.0 },
      { x: 0.60, y: 0.0 },
      { x: 0.74, y: 0.70 },
      { x: 0.61, y: 0.70 },
      { x: 0.53, y: 0.22 },
      { x: 0.42, y: 0.64 },
      { x: 0.31, y: 0.64 },
      { x: 0.19, y: 0.22 },
      { x: 0.12, y: 0.70 },
      { x: 0.0, y: 0.70 },
    ],
  });

  table['x'] = glyphFromPolys(0.64, {
    pts: [
      { x: 0.01, y: 0.0 },
      { x: 0.15, y: 0.0 },
      { x: 0.27, y: 0.24 },
      { x: 0.39, y: 0.0 },
      { x: 0.53, y: 0.0 },
      { x: 0.35, y: 0.35 },
      { x: 0.52, y: 0.70 },
      { x: 0.38, y: 0.70 },
      { x: 0.27, y: 0.46 },
      { x: 0.16, y: 0.70 },
      { x: 0.02, y: 0.70 },
      { x: 0.19, y: 0.35 },
    ],
  });

  table['y'] = glyphFromPolys(0.64, {
    pts: [
      { x: 0.06, y: -0.20 },
      { x: 0.19, y: -0.20 },
      { x: 0.30, y: 0.02 },
      { x: 0.54, y: 0.70 },
      { x: 0.40, y: 0.70 },
      { x: 0.27, y: 0.22 },
      { x: 0.14, y: 0.70 },
      { x: 0.0, y: 0.70 },
      { x: 0.20, y: 0.02 },
    ],
  });

  table['z'] = glyphFromPolys(0.62, {
    pts: [
      { x: 0.02, y: 0.0 },
      { x: 0.51, y: 0.0 },
      { x: 0.51, y: 0.12 },
      { x: 0.17, y: 0.12 },
      { x: 0.50, y: 0.58 },
      { x: 0.50, y: 0.70 },
      { x: 0.03, y: 0.70 },
      { x: 0.03, y: 0.58 },
      { x: 0.35, y: 0.58 },
      { x: 0.02, y: 0.12 },
    ],
  });

  // Engineering Symbols: - _ . / + = : ( ) ° Ø % , ! ?
  table['-'] = { advanceWidth: 0.54, contours: [makeRect(0.04, 0.39, 0.36, 0.13, true)] };
  table['_'] = { advanceWidth: 0.62, contours: [makeRect(0.02, -0.10, 0.50, 0.11, true)] };
  table['.'] = { advanceWidth: 0.32, contours: [makeRect(0.06, 0.0, 0.14, 0.14, true)] };
  table[','] = glyphFromPolys(0.32, {
    pts: [
      { x: 0.05, y: -0.14 },
      { x: 0.13, y: -0.14 },
      { x: 0.20, y: 0.14 },
      { x: 0.06, y: 0.14 },
    ],
  });
  table['/'] = glyphFromPolys(0.56, {
    pts: [
      { x: 0.02, y: 0.0 },
      { x: 0.15, y: 0.0 },
      { x: 0.44, y: 1.0 },
      { x: 0.31, y: 1.0 },
    ],
  });
  table['+'] = glyphFromPolys(0.70, {
    pts: [
      { x: 0.24, y: 0.20 },
      { x: 0.36, y: 0.20 },
      { x: 0.36, y: 0.41 },
      { x: 0.57, y: 0.41 },
      { x: 0.57, y: 0.53 },
      { x: 0.36, y: 0.53 },
      { x: 0.36, y: 0.74 },
      { x: 0.24, y: 0.74 },
      { x: 0.24, y: 0.53 },
      { x: 0.03, y: 0.53 },
      { x: 0.03, y: 0.41 },
      { x: 0.24, y: 0.41 },
    ],
  });
  table['='] = glyphFromPolys(
    0.70,
    { pts: makeRect(0.04, 0.30, 0.52, 0.12, true), ccw: true },
    { pts: makeRect(0.04, 0.56, 0.52, 0.12, true), ccw: true }
  );
  table[':'] = glyphFromPolys(
    0.34,
    { pts: makeRect(0.06, 0.0, 0.14, 0.14, true), ccw: true },
    { pts: makeRect(0.06, 0.46, 0.14, 0.14, true), ccw: true }
  );
  table['('] = {
    advanceWidth: 0.44,
    contours: [makeOpenArcBand(0.46, 0.46, 0.42, 0.62, 0.29, 0.54, 125, 235, 10)],
  };
  table[')'] = {
    advanceWidth: 0.44,
    contours: [makeOpenArcBand(-0.08, 0.46, 0.42, 0.62, 0.29, 0.54, -55, 55, 10)],
  };
  table['°'] = makeHollowEllipseGlyph(0.48, 0.22, 0.80, 0.18, 0.18, 0.08, 0.08, 12);

  // 'Ø': 工程直徑符號（1 個非自交單體 CCW 外環帶對角凸翼 + 2 個明確分離的 CW D 型內孔，嚴格單調角序無交叉）
  {
    const cx = 0.38;
    const cy = 0.50;
    const rxO = 0.33;
    const ryO = 0.44;
    const rxI = 0.20;
    const ryI = 0.31;
    const outerRing = makeEllipsePoly(cx, cy, rxO, ryO, 16, true);
    const outPhi: Point2D[] = [];
    for (let i = 0; i < outerRing.length; i++) {
      if (i === 2) {
        // 45° 右上對角耳片，依 CCW 順接 i=1 (22.5°) -> i=3 (67.5°)
        outPhi.push({ x: 0.64, y: 0.76 });
        outPhi.push({ x: 0.78, y: 0.92 });
        outPhi.push({ x: 0.70, y: 1.00 });
        outPhi.push({ x: 0.55, y: 0.85 });
      } else if (i === 10) {
        // 225° 左下對角耳片，依 CCW 順接 i=9 (202.5°) -> i=11 (247.5°)
        outPhi.push({ x: 0.12, y: 0.24 });
        outPhi.push({ x: -0.02, y: 0.08 });
        outPhi.push({ x: 0.06, y: 0.00 });
        outPhi.push({ x: 0.21, y: 0.15 });
      } else {
        outPhi.push(outerRing[i]);
      }
    }

    const halfBar = 0.065;
    const dirX = Math.SQRT1_2;
    const dirY = Math.SQRT1_2;
    const upperHolePts: Point2D[] = [];
    const lowerHolePts: Point2D[] = [];
    const N = 32;
    for (let i = 0; i < N; i++) {
      const a = (i * Math.PI * 2) / N;
      const px = cx + rxI * Math.cos(a);
      const py = cy + ryI * Math.sin(a);
      const signedDist = -(px - cx) * dirY + (py - cy) * dirX;
      if (signedDist > halfBar) {
        upperHolePts.push({ x: px, y: py });
      } else if (signedDist < -halfBar) {
        lowerHolePts.push({ x: px, y: py });
      }
    }

    table['Ø'] = {
      advanceWidth: 0.86,
      contours: [
        ensureWinding(sanitizeClosedPolygon(outPhi, 1e-4), true),
        ensureWinding(sanitizeClosedPolygon(upperHolePts, 1e-4), false),
        ensureWinding(sanitizeClosedPolygon(lowerHolePts, 1e-4), false),
      ],
    };
  }

  // '%': 三個完全分離的封閉輪廓群組（左上環含孔、斜槓實心棒、右下環含孔）
  table['%'] = {
    advanceWidth: 0.90,
    contours: [
      makeEllipsePoly(0.20, 0.80, 0.17, 0.17, 12, true),
      makeEllipsePoly(0.20, 0.80, 0.075, 0.075, 10, false),
      ensureWinding(
        [
          { x: 0.18, y: 0.0 },
          { x: 0.30, y: 0.0 },
          { x: 0.62, y: 1.0 },
          { x: 0.50, y: 1.0 },
        ],
        true
      ),
      makeEllipsePoly(0.60, 0.20, 0.17, 0.17, 12, true),
      makeEllipsePoly(0.60, 0.20, 0.075, 0.075, 10, false),
    ],
  };

  table['!'] = glyphFromPolys(
    0.34,
    { pts: makeRect(0.05, 0.26, 0.14, 0.74, true), ccw: true },
    { pts: makeRect(0.05, 0.0, 0.14, 0.14, true), ccw: true }
  );

  table['['] = glyphFromPolys(0.42, {
    pts: [
      { x: 0.04, y: 0.0 },
      { x: 0.32, y: 0.0 },
      { x: 0.32, y: 0.12 },
      { x: 0.16, y: 0.12 },
      { x: 0.16, y: 0.88 },
      { x: 0.32, y: 0.88 },
      { x: 0.32, y: 1.0 },
      { x: 0.04, y: 1.0 },
    ],
  });

  table[']'] = glyphFromPolys(0.42, {
    pts: [
      { x: 0.04, y: 0.0 },
      { x: 0.32, y: 0.0 },
      { x: 0.32, y: 1.0 },
      { x: 0.04, y: 1.0 },
      { x: 0.04, y: 0.88 },
      { x: 0.20, y: 0.88 },
      { x: 0.20, y: 0.12 },
      { x: 0.04, y: 0.12 },
    ],
  });

  // T2 預留防 unused lint
  void T;
  void T2;
}
