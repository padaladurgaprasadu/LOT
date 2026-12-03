// components/TravelHitlActionCard.tsx
"use client";

import React, { useState } from "react";
import {
  Train,
  Bus,
  Plane,
  Building2,
  Map,
  UtensilsCrossed,
  Ticket,
  Terminal,
  FileCode2,
  ShieldCheck,
  Check,
  X,
  ExternalLink,
} from "lucide-react";

export interface TravelActionCardData {
  service: string;
  title: string;
  summary: string;
  origin?: string;
  destination?: string;
  date?: string;
  checkIn?: string;
  checkOut?: string;
  trainNumber?: string;
  trainName?: string;
  busOperator?: string;
  airline?: string;
  flightNumber?: string;
  hotelName?: string;
  nearLandmark?: string;
  travelClass?: string;
  bookingUrl?: string;
  estimatedCost?: string;
  fareNote?: string;
  itinerary?: Array<string | { day?: string; title?: string; details?: string }>;
  rawPayload?: Record<string, any>;
}

const TRUSTED_PORTAL_DEFAULTS: Record<string, string> = {
  train_booking: "https://www.irctc.co.in/nget/train-search",
  bus_booking: "https://www.redbus.in/",
  flight_booking: "https://www.google.com/travel/flights",
  hotel_booking: "https://www.booking.com/",
  travel_itinerary: "https://www.irctc.co.in/",
};

function sanitizePortalUrl(rawUrl?: string, service?: string): string | null {
  if (rawUrl && /^https:\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(rawUrl.trim())) {
    return rawUrl.trim();
  }
  if (service && TRUSTED_PORTAL_DEFAULTS[service]) {
    return TRUSTED_PORTAL_DEFAULTS[service];
  }
  return null;
}

export const TravelHitlActionCard: React.FC<{
  data: TravelActionCardData;
}> = ({ data }) => {
  const [status, setStatus] = useState<"awaiting_approval" | "confirmed" | "cancelled">(
    "awaiting_approval"
  );
  const [travelerName, setTravelerName] = useState(
    String(data.rawPayload?.passenger || data.rawPayload?.guests || "Primary Traveler")
  );
  const [travelDate, setTravelDate] = useState(
    String(data.date || data.checkIn || new Date().toISOString().split("T")[0])
  );
  const [travelClass, setTravelClass] = useState(
    String(data.travelClass || data.rawPayload?.cabinClass || data.rawPayload?.roomType || "Standard")
  );

  const portalUrl = sanitizePortalUrl(data.bookingUrl, data.service);
  const isTravel =
    data.service === "train_booking" ||
    data.service === "bus_booking" ||
    data.service === "flight_booking" ||
    data.service === "hotel_booking" ||
    data.service === "travel_itinerary";

  const renderIcon = () => {
    switch (data.service) {
      case "train_booking":
        return <Train className="w-4 h-4 text-zinc-200" />;
      case "bus_booking":
        return <Bus className="w-4 h-4 text-zinc-200" />;
      case "flight_booking":
        return <Plane className="w-4 h-4 text-zinc-200" />;
      case "hotel_booking":
        return <Building2 className="w-4 h-4 text-zinc-200" />;
      case "travel_itinerary":
        return <Map className="w-4 h-4 text-zinc-200" />;
      case "food":
      case "food_ordering":
        return <UtensilsCrossed className="w-4 h-4 text-zinc-200" />;
      case "ticket_booking":
        return <Ticket className="w-4 h-4 text-zinc-200" />;
      case "command":
        return <Terminal className="w-4 h-4 text-zinc-200" />;
      default:
        return <FileCode2 className="w-4 h-4 text-zinc-200" />;
    }
  };

  return (
    <div className="w-full max-w-4xl mx-auto my-2 rounded-xl border border-white/15 bg-[#0c0c10] p-4 text-zinc-200 space-y-3">
      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-white/10">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="p-2 rounded-lg bg-white/[0.06] border border-white/10 shrink-0">
            {renderIcon()}
          </div>
          <div className="min-w-0">
            <div className="text-xs font-semibold text-zinc-100 truncate">{data.title}</div>
            <div className="text-[11px] text-zinc-400 truncate">{data.summary}</div>
          </div>
        </div>
        <span className="px-2 py-0.5 rounded border border-white/15 bg-white/[0.04] text-[10px] font-mono uppercase text-zinc-300 shrink-0">
          {status === "confirmed"
            ? "HITL Confirmed"
            : status === "cancelled"
            ? "Cancelled"
            : "Awaiting HITL Review"}
        </span>
      </div>

      {/* Route / Hotel Summary Row */}
      {isTravel && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs font-mono">
          {data.origin || data.destination ? (
            <div className="p-2.5 rounded-lg bg-white/[0.03] border border-white/10">
              <div className="text-[10px] text-zinc-500">Route</div>
              <div className="text-zinc-100 mt-0.5 truncate">
                {data.origin || "Origin"} → {data.destination || "Destination"}
              </div>
            </div>
          ) : (
            <div className="p-2.5 rounded-lg bg-white/[0.03] border border-white/10">
              <div className="text-[10px] text-zinc-500">Property / Hub</div>
              <div className="text-zinc-100 mt-0.5 truncate">
                {data.hotelName || data.nearLandmark || "Nearby Stay"}
              </div>
            </div>
          )}

          <div className="p-2.5 rounded-lg bg-white/[0.03] border border-white/10">
            <div className="text-[10px] text-zinc-500">Carrier / Option</div>
            <div className="text-zinc-100 mt-0.5 truncate">
              {data.trainName ||
                data.trainNumber ||
                data.busOperator ||
                (data.airline ? `${data.airline} ${data.flightNumber || ""}`.trim() : null) ||
                data.hotelName ||
                "Selected Option"}
            </div>
          </div>

          <div className="p-2.5 rounded-lg bg-white/[0.03] border border-white/10">
            <div className="text-[10px] text-zinc-500">Estimated Cost</div>
            <div className="text-zinc-100 mt-0.5 truncate">
              {data.estimatedCost || "Verify live fare"}
            </div>
          </div>
        </div>
      )}

      {/* Editable Pre-Booking Parameters (HITL Gate before Portal Handoff) */}
      {isTravel && status !== "cancelled" && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
          <label className="block space-y-1">
            <span className="text-[10px] font-mono text-zinc-500">Traveler / Guests</span>
            <input
              type="text"
              value={travelerName}
              onChange={(e) => setTravelerName(e.target.value)}
              disabled={status === "confirmed"}
              className="w-full px-2.5 py-1.5 rounded-lg bg-black border border-white/10 text-zinc-200 text-xs outline-none focus:border-white/30 disabled:opacity-60"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[10px] font-mono text-zinc-500">Date / Check-In</span>
            <input
              type="text"
              value={travelDate}
              onChange={(e) => setTravelDate(e.target.value)}
              disabled={status === "confirmed"}
              className="w-full px-2.5 py-1.5 rounded-lg bg-black border border-white/10 text-zinc-200 text-xs outline-none focus:border-white/30 disabled:opacity-60"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[10px] font-mono text-zinc-500">Class / Room</span>
            <input
              type="text"
              value={travelClass}
              onChange={(e) => setTravelClass(e.target.value)}
              disabled={status === "confirmed"}
              className="w-full px-2.5 py-1.5 rounded-lg bg-black border border-white/10 text-zinc-200 text-xs outline-none focus:border-white/30 disabled:opacity-60"
            />
          </label>
        </div>
      )}

      {/* Optional Multi-Stop Itinerary Preview */}
      {Array.isArray(data.itinerary) && data.itinerary.length > 0 && (
        <div className="rounded-lg bg-white/[0.02] border border-white/10 p-2.5 space-y-1 text-xs">
          <div className="text-[10px] font-mono uppercase text-zinc-500">Itinerary Legs</div>
          {data.itinerary.slice(0, 6).map((item, idx) => (
            <div key={idx} className="text-zinc-300 leading-snug">
              {typeof item === "string"
                ? `• ${item}`
                : `• ${item.day ? `${item.day}: ` : ""}${item.title || ""} ${item.details ? `— ${item.details}` : ""}`}
            </div>
          ))}
        </div>
      )}

      {/* Bottom HITL Safety Bar & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-white/10">
        <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
          <ShieldCheck className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
          <span>
            {data.fareNote ||
              "HITL Safety Gate: Review details first; no automatic payment or fake PNR is executed."}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {status === "awaiting_approval" ? (
            <>
              <button
                type="button"
                onClick={() => setStatus("cancelled")}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-white/15 bg-transparent hover:bg-white/[0.06] text-zinc-300 text-xs font-medium transition-colors"
              >
                <X className="w-3 h-3" />
                <span>Cancel</span>
              </button>
              <button
                type="button"
                onClick={() => setStatus("confirmed")}
                className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-white text-black hover:bg-zinc-200 text-xs font-semibold transition-colors"
              >
                <Check className="w-3 h-3" />
                <span>Approve Plan</span>
              </button>
            </>
          ) : status === "confirmed" && portalUrl ? (
            <a
              href={portalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-white text-black hover:bg-zinc-200 text-xs font-semibold transition-colors"
            >
              <span>Open Official Portal</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          ) : (
            <button
              type="button"
              onClick={() => setStatus("awaiting_approval")}
              className="px-2.5 py-1 rounded-lg border border-white/15 text-zinc-300 hover:text-white text-xs transition-colors"
            >
              Re-open Review
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
