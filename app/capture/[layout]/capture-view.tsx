// The capture view: one gallery, full viewport, from its entrance.
// walkMode places the camera at the room's camera start on mount
// (even with walking off); `bare` hides the quality toggle and the
// sun slider, so the screenshot is just the room. Medium render
// quality: shadows and environment stay, the expensive 2048 px
// directional shadow maps go — the captures render in reasonable
// time under software WebGL. After the scene has rendered 3 frames
// and at least 2 s have passed (photo textures load asynchronously),
// the wrapper marks itself data-capture-ready for the screenshot
// script to poll.
"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import GalleryScene from "@/components/gallery-scene";
import { createGalleryRoom, roomLayouts, type RoomLayout } from "@/lib/rooms";
import type { Artwork } from "@/lib/demo-data";

// QA hang (?qa=1): a demo exhibition with partitions and works on
// the walls, so render passes (per-exhibition bake, contact
// shadows, beams) can be screenshot-proven on the real engine.
// Plain captures keep the bare room for catalogue thumbnails.
function qaScene(layout: RoomLayout) {
  const room = createGalleryRoom(0, layout);
  const preset = roomLayouts[layout];
  const zc = preset.floorCenterZ;
  const backZ = zc - preset.depth / 2 + 0.18;
  const mk = (id: string, x: number, y: number, z: number, rotation: number, color: string, accent: string, frame?: string): Artwork => ({
    id, title: id, year: "2026", medium: "Acrylic", dimensions: "130 x 100 cm",
    description: "", color, accent, position: [x, y, z], rotation, scale: 1,
    roomId: room.id, ...(frame ? { frame } : {}),
  } as Artwork);
  const artworks = [
    mk("qa-1", -preset.width / 4, 1.9, backZ, 0, "#e8dcc8", "#c2502e"),
    mk("qa-2", 0, 1.9, backZ, 0, "#dfe6ea", "#274b63", "black"),
    mk("qa-3", preset.width / 4, 1.9, backZ, 0, "#f0e2d0", "#7a4a21", "none"),
    mk("qa-4", -preset.width / 2 + 0.18, 1.9, zc, Math.PI / 2, "#e6d8e8", "#5b3a6e"),
    mk("qa-5", preset.width / 2 - 0.18, 1.9, zc, -Math.PI / 2, "#dce8dc", "#3d5c3a", "wood"),
  ];
  if (layout === "sunlight") {
    room.sunlightElements = [
      { id: "qa-cloison", type: "cloison", name: "QA partition", x: 2.5, z: zc + 1.5, rotation: 0.5, color: "#f2e9d8", length: 5, height: 3.1, thickness: 0.24 },
    ];
  } else {
    room.partitionWalls = [
      { id: "qa-partition", x: 1.5, z: zc + 1, length: 5, orientation: "horizontal" },
    ];
  }
  return { room, artworks };
}

export default function CaptureView({ layout, qa = false }: { layout: RoomLayout; qa?: boolean }) {
  const scene = useMemo(() => (qa ? qaScene(layout) : { room: createGalleryRoom(0, layout), artworks: [] as Artwork[] }), [layout, qa]);
  const room = scene.room;
  const input = useRef(new Set<string>());
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const started = Date.now();
    let frames = 0;
    let raf = 0;
    const tick = () => {
      frames += 1;
      if (frames >= 3 && Date.now() - started >= (qa ? 7000 : 2000)) {
        setReady(true);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div
      data-capture-ready={ready ? "true" : undefined}
      style={{ position: "fixed", inset: 0, background: "#dfe6ee" }}
    >
      <GalleryScene
        artworks={scene.artworks}
        room={room}
        rooms={[room]}
        activeRoomId={room.id}
        className="gallery-canvas"
        interior
        walkMode
        walking={false}
        input={input}
        quality="medium"
        bare
      />
    </div>
  );
}
