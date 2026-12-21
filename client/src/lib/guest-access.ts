// Outside people's access (build guide P2) in the app: whether the signed-in person is a guest on
// their current farm, so the menu and pages fit their area. The server enforces the area itself.
import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { useFarm } from "@/lib/farm-context";
import { GUEST_HOME, guestMayOpen, type MyGuestAccess } from "@shared/guest-access";

export function useGuestAccess(): MyGuestAccess | undefined {
  const { currentFarm } = useFarm();
  const { data } = useQuery<MyGuestAccess>({
    queryKey: ["/api/guest-access/me", currentFarm?.id],
    queryFn: async () => {
      const res = await fetch("/api/guest-access/me", { credentials: "include" });
      return res.ok ? res.json() : { guest: false };
    },
    enabled: !!currentFarm,
    staleTime: 60_000,
  });
  return data;
}

/** Sends a guest to their own page when they open a page outside their area (or after it ended) */
export function GuestRedirect() {
  const [location, navigate] = useLocation();
  const access = useGuestAccess();
  useEffect(() => {
    if (!access?.guest || !access.kind || location === GUEST_HOME) return;
    if (!access.active || !guestMayOpen(access.kind, location)) navigate(GUEST_HOME, { replace: true });
  }, [access, location, navigate]);
  return null;
}
