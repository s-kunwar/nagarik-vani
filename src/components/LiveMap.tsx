import React, { useEffect, useRef, useState } from 'react';
import type { Suggestion } from '../types';
import { AlertCircle, Compass, FileText } from 'lucide-react';
import L from 'leaflet';

interface LiveMapProps {
  suggestions: Suggestion[];
  onOpenSuggestion: (suggestion: Suggestion) => void;
  onUpvote: (id: string) => Promise<void>;
}

const CATEGORY_ICONS: Record<Suggestion['category'], string> = {
  ROADS: '🛣️',
  WASTE: '♻️',
  STREETLIGHTS: '💡',
  WATER_SUPPLY: '💧',
};

const STATUS_COLORS: Record<Suggestion['status'], string> = {
  SUBMITTED: '#eab308',
  UNDER_REVIEW: '#eab308',
  IN_PROGRESS: '#2563eb',
  RESOLVED_PENDING_CONFIRMATION: '#f97316',
  CLOSED: '#16a34a',
  REJECTED: '#6b7280',
  REOPENED: '#2563eb',
};

const CATEGORY_LABELS: Record<Suggestion['category'], string> = {
  ROADS: 'Roads',
  WASTE: 'Waste',
  STREETLIGHTS: 'Streetlights',
  WATER_SUPPLY: 'Water supply',
};

export const LiveMap: React.FC<LiveMapProps> = ({ suggestions, onOpenSuggestion, onUpvote }) => {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<L.Map | null>(null);
  const markersLayerRef = useRef<L.LayerGroup | null>(null);
  const [activeSite, setActiveSite] = useState<Suggestion | null>(null);
  const validSuggestions = suggestions.filter((item) =>
    Number.isFinite(item.latitude) && Number.isFinite(item.longitude)
  );

  useEffect(() => {
    if (!mapContainerRef.current) return;
    if (!mapInstanceRef.current) {
      const initial = validSuggestions[0];
      const map = L.map(mapContainerRef.current, {
        center: initial ? [initial.latitude, initial.longitude] : [22.5937, 78.9629],
        zoom: initial ? 12 : 5,
        zoomControl: true,
      });
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap | Nagarik Vani',
        maxZoom: 18,
      }).addTo(map);
      markersLayerRef.current = L.layerGroup().addTo(map);
      mapInstanceRef.current = map;
    }

    const map = mapInstanceRef.current;
    const markersLayer = markersLayerRef.current;
    if (!map || !markersLayer) return;
    markersLayer.clearLayers();
    const bounds = L.latLngBounds([]);

    validSuggestions.forEach((suggestion) => {
      bounds.extend([suggestion.latitude, suggestion.longitude]);
      const color = STATUS_COLORS[suggestion.status];
      const icon = L.divIcon({
        className: 'civic-map-pin',
        html: `<div style="background:${color};color:white;border:2.5px solid #232b28;border-radius:50% 50% 50% 0;transform:rotate(-45deg);width:34px;height:34px;display:flex;align-items:center;justify-content:center;box-shadow:2px 2px 0 #232b28"><span style="transform:rotate(45deg);font-size:15px">${CATEGORY_ICONS[suggestion.category]}</span></div>`,
        iconSize: [34, 34],
        iconAnchor: [17, 34],
        popupAnchor: [0, -34],
      });
      const marker = L.marker([suggestion.latitude, suggestion.longitude], { icon });
      const popup = document.createElement('div');
      popup.style.cssText = "font-family:Inter,sans-serif;min-width:190px;padding:4px;background:#fffef9;color:#232b28;border-radius:8px";
      const heading = document.createElement('strong');
      heading.textContent = suggestion.title;
      heading.style.cssText = 'display:block;font-size:14px;margin-bottom:5px';
      const category = document.createElement('span');
      category.textContent = `${CATEGORY_ICONS[suggestion.category]} ${CATEGORY_LABELS[suggestion.category]}`;
      category.style.cssText = 'display:block;font-size:11px;font-weight:800;color:#1e7587;margin-bottom:5px';
      const status = document.createElement('span');
      status.textContent = suggestion.status.replace(/_/g, ' ');
      status.style.cssText = `display:block;font-size:10px;font-weight:900;color:${color};text-transform:uppercase`;
      const votes = document.createElement('span');
      votes.textContent = `▲ ${suggestion.upvote_count} upvotes`;
      votes.style.cssText = 'display:block;font-size:12px;font-weight:800;margin:6px 0';
      const upvote = document.createElement('button');
      upvote.type = 'button';
      upvote.textContent = 'Upvote (▲)';
      upvote.style.cssText = 'padding:5px 9px;border:1px solid #232b28;border-radius:7px;background:#fef3c7;font-weight:800;cursor:pointer';
      upvote.addEventListener('click', () => void onUpvote(suggestion.id));
      popup.append(heading, category, status, votes, upvote);
      marker.bindPopup(popup);
      marker.on('click', () => setActiveSite(suggestion));
      markersLayer.addLayer(marker);
    });

    if (validSuggestions.length > 0 && bounds.isValid()) {
      map.fitBounds(bounds, { padding: [40, 40], maxZoom: 14 });
    }
  }, [suggestions, onUpvote]);

  useEffect(() => () => {
    mapInstanceRef.current?.remove();
    mapInstanceRef.current = null;
    markersLayerRef.current = null;
  }, []);

  return (
    <div className="comic-card rounded-2xl p-4 sm:p-6 mb-6 shadow-md overflow-hidden bg-[#fffdfa]">
      <div className="roof-scallops-green -mx-4 sm:-mx-6 -mt-4 sm:-mt-6 mb-4" />
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 border-b-2 border-[#232b28]/15 pb-3.5 mb-5">
        <div>
          <div className="flex items-center gap-2.5 mb-1.5">
            <span className="bg-[#1e7587] text-white border-2 border-[#232b28] text-[11px] font-black px-2.5 py-0.5 rounded-full">WARD ISSUE MAP</span>
            <span className="text-xs font-mono font-black text-[#2f855a]">{validSuggestions.length} mapped tickets</span>
          </div>
          <h3 className="text-xl sm:text-2xl font-black text-[#232b28] flex items-center gap-2"><Compass className="w-5 h-5 text-[#1e7587]" />Civic issue map</h3>
          <p className="text-xs sm:text-sm text-[#55694a] mt-0.5 font-semibold">Explore reports by location, category and action status.</p>
        </div>
        <div className="flex flex-wrap gap-2 text-[10px] font-black uppercase">
          {[['#eab308', 'Submitted'], ['#2563eb', 'In progress'], ['#f97316', 'Awaiting citizen'], ['#16a34a', 'Closed']].map(([color, label]) => <span key={label} className="flex items-center gap-1"><i className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: color }} />{label}</span>)}
        </div>
      </div>
      <div className="comic-inset rounded-2xl overflow-hidden bg-white">
        <div ref={mapContainerRef} className="w-full h-80 sm:h-96 z-0" style={{ minHeight: '320px' }} />
        <div className="bg-[#faf5e8] border-t-2 border-[#232b28] p-3.5 px-4 text-xs sm:text-sm flex flex-wrap items-center justify-between gap-3 text-[#232b28]">
          <div className="flex flex-wrap items-center gap-3 font-extrabold text-[#55694a]">
            <span>📍 {validSuggestions.length} civic reports plotted</span><span className="hidden sm:inline">•</span><span>OpenStreetMap</span>
          </div>
          {activeSite && <div className="flex flex-wrap items-center gap-2.5">
            <span className="font-mono font-black text-[#1e7587]">{activeSite.id} · {activeSite.ward_id}</span>
            <button type="button" onClick={() => onOpenSuggestion(activeSite)} className="comic-btn-pink px-3 py-1.5 text-xs font-black flex items-center gap-1.5"><FileText className="w-3.5 h-3.5" />View ticket</button>
            {activeSite.priority === 'HIGH_PRIORITY' && <AlertCircle className="w-4 h-4 text-[#b91c1c]" />}
          </div>}
        </div>
      </div>
    </div>
  );
};
