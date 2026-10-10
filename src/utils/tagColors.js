// GoHighLevel style tag colors and hierarchy utilities

export const TAG_COLOR_PALETTES = [
  { id: "slate", name: "Slate", hex: "#64748B", bg: "#F1F5F9", border: "#CBD5E1", text: "#334155" },
  { id: "blue", name: "Blue", hex: "#2563EB", bg: "#EFF6FF", border: "#BFDBFE", text: "#1D4ED8" },
  { id: "indigo", name: "Indigo", hex: "#4F46E5", bg: "#EEF2FF", border: "#C7D2FE", text: "#4338CA" },
  { id: "violet", name: "Violet", hex: "#7C3AED", bg: "#F5F3FF", border: "#DDD6FE", text: "#6D28D9" },
  { id: "purple", name: "Purple", hex: "#9333EA", bg: "#FAF5FF", border: "#E9D5FF", text: "#7E22CE" },
  { id: "pink", name: "Pink", hex: "#DB2777", bg: "#FDF2F8", border: "#FBCFE8", text: "#BE185D" },
  { id: "rose", name: "Rose", hex: "#E11D48", bg: "#FFF1F2", border: "#FECDD3", text: "#BE123C" },
  { id: "red", name: "Red", hex: "#DC2626", bg: "#FEF2F2", border: "#FECACA", text: "#B91C1C" },
  { id: "orange", name: "Orange", hex: "#EA580C", bg: "#FFF7ED", border: "#FFEDD5", text: "#C2410C" },
  { id: "amber", name: "Amber", hex: "#D97706", bg: "#FFFBEB", border: "#FDE68A", text: "#B45309" },
  { id: "emerald", name: "Emerald", hex: "#059669", bg: "#ECFDF5", border: "#A7F3D0", text: "#047857" },
  { id: "green", name: "Green", hex: "#16A34A", bg: "#F0FDF4", border: "#BBF7D0", text: "#15803D" },
  { id: "teal", name: "Teal", hex: "#0D9488", bg: "#F0FDFA", border: "#99F6E4", text: "#0F766E" },
  { id: "cyan", name: "Cyan", hex: "#0284C7", bg: "#F0F9FF", border: "#BAE6FD", text: "#0369A1" },
];

export const DEFAULT_TAG_COLOR = "#64748B";

// Convert hex to rgb
export function hexToRgb(hex) {
  if (!hex || typeof hex !== "string") return { r: 100, g: 116, b: 139 };
  let cleaned = hex.replace("#", "").trim();
  if (cleaned.length === 3) {
    cleaned = cleaned.split("").map(c => c + c).join("");
  }
  if (cleaned.length !== 6) return { r: 100, g: 116, b: 139 };

  const num = parseInt(cleaned, 16);
  if (isNaN(num)) return { r: 100, g: 116, b: 139 };
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

// Calculate readable styles from color
export function getTagColorStyle(colorInput) {
  if (!colorInput) {
    return {
      dotColor: "#64748B",
      backgroundColor: "#F1F5F9",
      borderColor: "#CBD5E1",
      color: "#334155",
      badgeClass: "",
    };
  }

  // Check if it's one of predefined palettes
  const matchedPalette = TAG_COLOR_PALETTES.find(
    p => p.hex.toLowerCase() === colorInput.toLowerCase() || p.id.toLowerCase() === colorInput.toLowerCase()
  );

  if (matchedPalette) {
    return {
      dotColor: matchedPalette.hex,
      backgroundColor: matchedPalette.bg,
      borderColor: matchedPalette.border,
      color: matchedPalette.text,
      badgeClass: "",
    };
  }

  // Otherwise calculate RGB based tint
  const rgb = hexToRgb(colorInput);
  // Perceived brightness (0 to 1)
  const brightness = (rgb.r * 299 + rgb.g * 587 + rgb.b * 114) / 1000 / 255;

  // Darken text color if color is too light for white background
  let textR = rgb.r;
  let textG = rgb.g;
  let textB = rgb.b;
  if (brightness > 0.55) {
    textR = Math.max(0, Math.floor(textR * 0.6));
    textG = Math.max(0, Math.floor(textG * 0.6));
    textB = Math.max(0, Math.floor(textB * 0.6));
  }

  return {
    dotColor: colorInput,
    backgroundColor: `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.12)`,
    borderColor: `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.28)`,
    color: `rgb(${textR}, ${textG}, ${textB})`,
    badgeClass: "",
  };
}

// Search metadata for a tag by name
export function findTagMeta(tagName, tagsMeta = []) {
  if (!tagName || !Array.isArray(tagsMeta)) return null;
  const lower = String(tagName).trim().toLowerCase();
  return tagsMeta.find(t => t && t.name && t.name.trim().toLowerCase() === lower) || null;
}

// Build hierarchical tree structure from flat tag list
export function buildTagTree(tags = []) {
  const idMap = new Map();
  const nameMap = new Map();

  tags.forEach(tag => {
    idMap.set(tag.id, { ...tag, children: [] });
    if (tag.name) {
      nameMap.set(tag.name.toLowerCase().trim(), tag.id);
    }
  });

  const roots = [];

  tags.forEach(tag => {
    const item = idMap.get(tag.id);
    if (!item) return;

    // Check if tag has valid parent
    if (tag.parent_id && idMap.has(tag.parent_id) && tag.parent_id !== tag.id) {
      const parent = idMap.get(tag.parent_id);
      item.parent_name = parent.name;
      parent.children.push(item);
    } else {
      item.parent_id = null;
      item.parent_name = "";
      roots.push(item);
    }
  });

  // Calculate flat list with depth for hierarchical table rendering
  const flatTree = [];
  function traverse(node, depth = 0, path = []) {
    const currentPath = [...path, node.name];
    flatTree.push({
      ...node,
      depth,
      hasChildren: node.children && node.children.length > 0,
      path: currentPath.join(" / "),
    });
    if (node.children && node.children.length > 0) {
      node.children.forEach(child => traverse(child, depth + 1, currentPath));
    }
  }

  roots.forEach(root => traverse(root, 0, []));

  return { roots, flatTree, idMap, nameMap };
}
