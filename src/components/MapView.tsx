import { useEffect, useRef } from 'react';
import L from 'leaflet';
import type { DoorToDoorBreakdown, PropertyItem, Workplace } from '../types';
import { getCommuteBandColor } from '../engine/doorToDoor';

interface ItemWithCalc {
  property: PropertyItem;
  breakdown: DoorToDoorBreakdown;
}

interface Props {
  workplace: Workplace;
  items: ItemWithCalc[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function MapView({ workplace, items, selectedId, onSelect }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [workplace.location.lat, workplace.location.lng],
      zoom: 12,
      zoomControl: true,
    });

    // OpenStreetMap タイル（APIキー不要）
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 18,
    }).addTo(map);

    mapRef.current = map;
    layerGroupRef.current = L.layerGroup().addTo(map);

    return () => {
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, [workplace.location.lat, workplace.location.lng]);

  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group) return;

    group.clearLayers();

    // 勤務先マーカー
    const hqIcon = L.divIcon({
      className: 'custom-pin-wrap',
      html: `<div class="hq-pin">🏢 本社</div>`,
      iconSize: [74, 30],
      iconAnchor: [37, 15],
    });
    L.marker([workplace.location.lat, workplace.location.lng], {
      icon: hqIcon,
      zIndexOffset: 1000,
    })
      .bindPopup(
        `<strong>${workplace.name}</strong><br/>${workplace.building}<br/>${workplace.address}`
      )
      .addTo(group);

    // 物件マーカー（ドアトゥドア時間で色分け）
    items.forEach(({ property, breakdown }) => {
      const color = getCommuteBandColor(breakdown.totalMin);
      const isSelected = property.id === selectedId;
      const pinIcon = L.divIcon({
        className: 'custom-pin-wrap',
        html: `<div class="prop-pin ${isSelected ? 'selected' : ''}" style="background:${color}">${Math.round(
          breakdown.totalMin
        )}分</div>`,
        iconSize: [48, 24],
        iconAnchor: [24, 12],
      });

      const marker = L.marker([property.location.lat, property.location.lng], {
        icon: pinIcon,
        zIndexOffset: isSelected ? 900 : 100,
      });

      marker.on('click', () => onSelect(property.id));
      marker.bindTooltip(
        `${property.title}<br/>実質 ${breakdown.totalMin.toFixed(1)}分（¥${(
          (property.rentYen + property.managementFeeYen) /
          10000
        ).toFixed(1)}万）`,
        { direction: 'top', offset: [0, -10] }
      );
      marker.addTo(group);

      if (isSelected) {
        L.polyline(
          [
            [property.location.lat, property.location.lng],
            [workplace.location.lat, workplace.location.lng],
          ],
          {
            color,
            weight: 2.5,
            dashArray: '6 6',
            opacity: 0.7,
          }
        ).addTo(group);
      }
    });
  }, [items, selectedId, workplace, onSelect]);

  return <div ref={containerRef} className="map-canvas" />;
}
