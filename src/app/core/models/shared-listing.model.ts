/**
 * Shared listing: renting out PART of a House or Flat (e.g. 1 room of a 3-room house).
 * Mirrors the backend contract for `isShared` / `sharedDetails` on a property.
 */

export const SHARED_OCCUPANCY_OPTIONS         = ['Private', 'Shared'] as const;
export const SHARED_BATHROOM_OPTIONS          = ['Shared', 'Separate', 'Attached'] as const;
export const SHARED_KITCHEN_OPTIONS           = ['Shared', 'Separate', 'Not Available'] as const;
export const SHARED_LIVING_ROOM_OPTIONS       = ['Shared', 'Not Available'] as const;
export const SHARED_LAUNDRY_OPTIONS           = ['Shared', 'Separate', 'Not Available'] as const;
export const SHARED_ENTRANCE_OPTIONS          = ['Shared', 'Separate'] as const;
export const SHARED_TENANT_PREFERENCE_OPTIONS = ['Any', 'Male', 'Female', 'Family', 'Students', 'Working Professionals'] as const;

export type SharedOccupancy        = (typeof SHARED_OCCUPANCY_OPTIONS)[number];
export type SharedBathroom         = (typeof SHARED_BATHROOM_OPTIONS)[number];

/** Occupancy is sent as "Private" / "Shared" but shown as "Private room" / "Shared room". */
export const SHARED_OCCUPANCY_LABELS: Record<SharedOccupancy, string> = {
  Private: 'Private room',
  Shared:  'Shared room',
};
export type SharedKitchen          = (typeof SHARED_KITCHEN_OPTIONS)[number];
export type SharedLivingRoom       = (typeof SHARED_LIVING_ROOM_OPTIONS)[number];
export type SharedLaundry          = (typeof SHARED_LAUNDRY_OPTIONS)[number];
export type SharedEntrance         = (typeof SHARED_ENTRANCE_OPTIONS)[number];
export type SharedTenantPreference = (typeof SHARED_TENANT_PREFERENCE_OPTIONS)[number];

export interface SharedDetails {
  roomsAvailable:     number;
  occupancy:          SharedOccupancy;
  bathroom:           SharedBathroom;
  kitchen:            SharedKitchen;
  livingRoom?:        SharedLivingRoom;
  laundry?:           SharedLaundry;
  entrance?:          SharedEntrance;
  currentOccupants?:  number;
  tenantPreference?:  SharedTenantPreference;
  utilitiesIncluded?: boolean;
}

/** Slug of the "Shared" property type (GET /api/property-catalog). Listings of this type are always shared. */
export const SHARED_PROPERTY_TYPE_SLUG = 'shared';

/** Backend `purpose` value that allows shared listings. */
export const SHAREABLE_PURPOSE = 'For Rent';

/** Older properties may omit the fields entirely; treat missing as not shared. */
export function isSharedProperty(doc: { isShared?: boolean | null; sharedDetails?: SharedDetails | null } | null | undefined): boolean {
  return doc?.isShared === true && doc.sharedDetails != null;
}

/** e.g. "Shared · Private room · 1 room". Parts that are missing are left out. */
export function formatSharedBadgeLabel(details: SharedDetails | null | undefined): string {
  const rooms     = details?.roomsAvailable;
  const occupancy = details?.occupancy ? SHARED_OCCUPANCY_LABELS[details.occupancy] : null;
  const roomCount = rooms != null && Number.isFinite(rooms) ? `${rooms} ${rooms === 1 ? 'room' : 'rooms'}` : null;
  return ['Shared', occupancy, roomCount].filter(Boolean).join(' · ');
}

export interface SharedDetailLine { label: string; value: string; }

/** Readable label/value pairs for each filled field; empty optional fields are skipped. */
export function formatSharedDetailLines(details: SharedDetails | null | undefined): SharedDetailLine[] {
  if (!details) return [];
  const lines: SharedDetailLine[] = [];
  const push = (label: string, value: string | null | undefined) => {
    if (value != null && value !== '') lines.push({ label, value });
  };

  push('Rooms available',    details.roomsAvailable != null ? String(details.roomsAvailable) : null);
  push('Occupancy',          details.occupancy ? SHARED_OCCUPANCY_LABELS[details.occupancy] : null);
  push('Bathroom',           details.bathroom === 'Attached' ? 'Attached (private)' : details.bathroom);
  push('Kitchen',            details.kitchen);
  push('Living room',        details.livingRoom);
  push('Laundry',            details.laundry);
  push('Entrance',           details.entrance);
  push('Current occupants',  details.currentOccupants != null ? String(details.currentOccupants) : null);
  push('Preferred tenants',  details.tenantPreference);
  push('Utilities included', details.utilitiesIncluded == null ? null : details.utilitiesIncluded ? 'Yes' : 'No');
  return lines;
}
