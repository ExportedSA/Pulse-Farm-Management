import { Home, Syringe, Pill, Users, Sprout, Heart, Settings, BarChart3, ChevronDown, MessageSquare, Shield, FileText, Briefcase, Wrench, Scale, ChevronRight, GitFork, Rocket, Stethoscope, Baby, ClipboardList, Clock, Calendar, HardHat, Map as MapIcon } from "lucide-react";
import { Link, useLocation } from "wouter";
import { useState, ComponentProps } from "react";
import { useChatContext } from "@/contexts/ChatContext";
import { useFarm } from "@/lib/farm-context";
import { useGuestAccess } from "@/lib/guest-access";
import { GUEST_HOME, guestMayOpen, type GuestKind } from "@shared/guest-access";
import { Badge } from "@/components/ui/badge";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubItem,
  SidebarMenuSubButton,
  SidebarHeader,
  SidebarFooter,
  useSidebar,
} from "@/components/ui/sidebar";

type AppSidebarProps = ComponentProps<typeof Sidebar>;
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";

// Simplified menu structure - Minda-inspired flat navigation
// Key principle: Most used items at top, minimal nesting, logical grouping
const menuItems = [
  // Primary navigation - always visible
  { title: "Overview", url: "/app", icon: Home },
  { title: "Farm map", url: "/app/farm-map", icon: MapIcon },
  { title: "Records", url: "/app/records", icon: ClipboardList },
  { title: "Compliance", url: "/app/compliance-overview", icon: Shield },
  
  // Animals - core functionality
  {
    title: "Animals",
    icon: Users,
    subItems: [
      { title: "All Animals", url: "/app/animals" },
      { title: "Groups", url: "/app/groups" },
      { title: "In and out", url: "/app/animals-in-out" },
      { title: "Weights", url: "/app/weight-growth" },
      { title: "Keep and cull", url: "/app/cow-ranking" },
      { title: "Stock Reconciliation", url: "/app/stock-reconciliation" },
      { title: "Import CSV", url: "/app/import" },
      { title: "Partner files & Xero", url: "/app/partners" },
    ],
  },
  
  // Health & Treatments - consolidated
  {
    title: "Health",
    icon: Syringe,
    subItems: [
      { title: "Treatments", url: "/app/treatments/current" },
      { title: "Batch Treatment", url: "/app/batch-treatment" },
      { title: "Vaccination", url: "/app/vaccination" },
      { title: "Medicines & Stock", url: "/app/medicines" },
      { title: "Health Monitoring", url: "/app/health-monitoring" },
      { title: "Veterinary", url: "/app/veterinary" },
      { title: "Lab Results", url: "/app/lab-results" },
      { title: "Health Analytics", url: "/app/health-analytics" },
      { title: "Health Reports", url: "/app/health/reports" },
      { title: "Withholding & Reminders", url: "/app/alerts" },
      { title: "Field Mode", url: "/app/field-mode" },
    ],
  },
  
  // Drafting
  {
    title: "Drafting",
    icon: GitFork,
    subItems: [
      { title: "Shed", url: "/app/shed" },
      { title: "Smart Groups", url: "/app/smart-groups" },
      { title: "Bulk Operations", url: "/app/bulk-operations" },
    ],
  },
  
  // Reproduction
  {
    title: "Reproduction",
    icon: Heart,
    subItems: [
      { title: "Dashboard", url: "/app/reproduction-management" },
      { title: "Events", url: "/app/reproduction" },
      { title: "Milk Production", url: "/app/milk-production" },
    ],
  },
  
  // Pastures - simplified
  {
    title: "Pastures",
    icon: Sprout,
    subItems: [
      { title: "All Pastures", url: "/app/pastures" },
      { title: "Pasture Walk", url: "/app/pasture-walk" },
      { title: "Satellite estimate", url: "/app/satellite-pasture" },
      { title: "Growth, crops & feed budget", url: "/app/land" },
      { title: "Rotation", url: "/app/pasture-rotation" },
    ],
  },
  
  // Operations - consolidated
  {
    title: "Operations",
    icon: Briefcase,
    subItems: [
      { title: "Hub", url: "/app/operations" },
      { title: "Tasks", url: "/app/tasks" },
      { title: "Jobs", url: "/app/jobs" },
      { title: "Jobs Board", url: "/app/kanban" },
      { title: "Recurring Tasks", url: "/app/recurring-tasks" },
      { title: "Roster", url: "/app/roster" },
      { title: "Timesheets", url: "/app/timesheets" },
      { title: "Calendar", url: "/app/calendar" },
      { title: "Staff", url: "/app/operations/staff" },
      { title: "Contractors", url: "/app/operations/contractors" },
      { title: "Weather", url: "/app/weather" },
    ],
  },
  
  // Equipment - new top-level module
  {
    title: "Equipment",
    icon: Wrench,
    subItems: [
      { title: "All Equipment", url: "/app/equipment" },
      { title: "Maintenance", url: "/app/equipment/maintenance" },
      { title: "Service History", url: "/app/equipment/history" },
    ],
  },
  
  // Schemes and registers that sit beside the audit pack
  {
    title: "Safety & schemes",
    icon: HardHat,
    subItems: [
      { title: "Health & Safety", url: "/app/compliance" },
      { title: "Emergency plan", url: "/app/emergency" },
      { title: "On site now", url: "/app/on-site" },
      { title: "NAIT", url: "/app/nait" },
      { title: "Farm plan (FEP / FWFP)", url: "/app/farm-plan" },
    ],
  },
  
  // Reports
  {
    title: "Reports",
    icon: BarChart3,
    subItems: [
      { title: "Dashboard", url: "/app/dashboard" },
      { title: "Weekly report", url: "/app/weekly-report" },
      { title: "Ask Pulse", url: "/app/assistant" },
      { title: "Analytics", url: "/app/analytics" },
      { title: "Herd Reports", url: "/app/herd-reports" },
      { title: "Animal Report", url: "/app/reports/animals" },
      { title: "Timesheet Report", url: "/app/reports/timesheets" },
      { title: "Safety Report", url: "/app/reports/safety" },
      { title: "Financial", url: "/app/financial" },
      { title: "Export", url: "/app/reports" },
    ],
  },
  
  // Setup & System
  {
    title: "Setup",
    icon: Rocket,
    subItems: [
      { title: "Onboarding", url: "/app/setup" },
      { title: "Billing", url: "/app/billing" },
      { title: "Activity log", url: "/app/activity" },
      { title: "Outside access", url: "/app/outside-access" },
      { title: "Settings", url: "/app/settings" },
      { title: "Multi-Farm", url: "/app/multi-farm" },
    ],
  },
  
  // Communication
  { title: "Chat", url: "/app/chat", icon: MessageSquare },
];

type MenuItem = (typeof menuItems)[number];

function guestMenu(kind: GuestKind, active: boolean): MenuItem[] {
  const home = { title: "My access", url: GUEST_HOME, icon: Shield } as MenuItem;
  if (!active) return [home];
  return [home, ...menuItems.flatMap((item: MenuItem): MenuItem[] => {
    if (item.subItems) {
      const subItems = item.subItems.filter(s => guestMayOpen(kind, s.url) && s.url !== "/app/outside-access");
      return subItems.length ? [{ ...item, subItems } as MenuItem] : [];
    }
    return (item.url !== "/app" || kind === "family") && guestMayOpen(kind, item.url) ? [item] : [];
  })];
}

export function AppSidebar({ ...props }: AppSidebarProps) {
  const [location] = useLocation();
  const [openMenus, setOpenMenus] = useState<string[]>([]);
  const { setOpen, setOpenMobile } = useSidebar();
  const { getTotalUnreadCount } = useChatContext();
  // Contractors work only on the jobs shared with them, on the farm map
  const { currentFarm } = useFarm();
  // Outside people (P2) see their own page and the pages of their area
  const guest = useGuestAccess();
  const items = currentFarm?.role === "contractor" ? menuItems.filter(i => i.url === "/app/farm-map")
    : guest?.guest && guest.kind ? guestMenu(guest.kind, !!guest.active) : menuItems;

  const handleMenuClick = () => {
    setOpen(false);
    setOpenMobile(false);
  };

  const toggleSubmenu = (title: string) => {
    setOpenMenus(prev => 
      prev.includes(title) 
        ? prev.filter(t => t !== title)
        : [...prev, title]
    );
  };

  // Divvi-inspired colors
  const colors = {
    bg: '#faf8f5',
    bgHover: '#f0ebe4',
    text: '#1a3a2f',
    textMuted: '#636e72',
    border: '#e8e4de',
    active: '#1a3a2f',
  };

  return (
    <Sidebar data-testid="sidebar-main" style={{ backgroundColor: colors.bg }}>
      <SidebarHeader className="p-4" style={{ borderBottom: `1px solid ${colors.border}` }}>
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg flex items-center justify-center" style={{ backgroundColor: colors.active }}>
            <span className="text-white font-bold text-lg">P</span>
          </div>
          <span className="font-semibold text-lg" style={{ color: colors.text }}>Pulse</span>
        </div>
      </SidebarHeader>
      <SidebarContent style={{ backgroundColor: colors.bg }}>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              {items.map((item) => {
                if (item.subItems) {
                  return (
                    <Collapsible
                      key={item.title}
                      open={openMenus.includes(item.title)}
                      onOpenChange={() => toggleSubmenu(item.title)}
                    >
                      <SidebarMenuItem>
                        <CollapsibleTrigger asChild>
                          <SidebarMenuButton
                            data-testid={`link-sidebar-${item.title.toLowerCase().replace(/ /g, '-')}`}
                            className="hover:bg-[#f0ebe4]"
                          >
                            <item.icon className="w-5 h-5" style={{ color: colors.textMuted }} strokeWidth={1.5} />
                            <span className="text-sm font-medium" style={{ color: colors.text }}>{item.title}</span>
                            <ChevronRight className={`ml-auto h-4 w-4 transition-transform ${openMenus.includes(item.title) ? 'rotate-90' : ''}`} style={{ color: colors.textMuted }} />
                          </SidebarMenuButton>
                        </CollapsibleTrigger>
                        <CollapsibleContent>
                          <SidebarMenuSub>
                            {item.subItems.map((subItem) => (
                              <SidebarMenuSubItem key={subItem.title}>
                                <SidebarMenuSubButton
                                  asChild
                                  isActive={location === subItem.url}
                                  data-testid={`link-sidebar-${subItem.title.toLowerCase().replace(/ /g, '-')}`}
                                  onClick={handleMenuClick}
                                  className="hover:bg-[#f0ebe4] data-[active=true]:bg-[#1a3a2f] data-[active=true]:text-white"
                                >
                                  <Link href={subItem.url}>
                                    <span className="text-sm" style={{ color: colors.textMuted }}>{subItem.title}</span>
                                  </Link>
                                </SidebarMenuSubButton>
                              </SidebarMenuSubItem>
                            ))}
                          </SidebarMenuSub>
                        </CollapsibleContent>
                      </SidebarMenuItem>
                    </Collapsible>
                  );
                }

                const active = location === item.url || (item.url !== "/app" && location.startsWith(item.url!));
                return (
                  <SidebarMenuItem key={item.title}>
                    <SidebarMenuButton
                      asChild
                      isActive={active}
                      data-testid={`link-sidebar-${item.title.toLowerCase().replace(/ /g, '-')}`}
                      onClick={handleMenuClick}
                      className="hover:bg-[#f0ebe4] data-[active=true]:bg-[#1a3a2f] data-[active=true]:text-white"
                    >
                      <Link href={item.url!}>
                        {/* White on the dark highlight when it's the open page */}
                        <item.icon className="w-5 h-5" style={{ color: active ? '#fff' : colors.textMuted }} strokeWidth={1.5} />
                        <span className="text-sm font-medium" style={{ color: active ? '#fff' : colors.text }}>{item.title}</span>
                        {item.title === "Chat" && getTotalUnreadCount() > 0 && (
                          <Badge className="text-xs px-1.5 py-0.5 min-w-[20px] text-center ml-auto" style={{ backgroundColor: '#c9a227', color: '#fff' }}>
                            {getTotalUnreadCount() > 99 ? '99+' : getTotalUnreadCount()}
                          </Badge>
                        )}
                      </Link>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="p-4" style={{ borderTop: `1px solid ${colors.border}`, backgroundColor: colors.bg }}>
        <div className="text-xs" style={{ color: colors.textMuted }}>
          Pulse v2.0
        </div>
      </SidebarFooter>
    </Sidebar>
  );
}
