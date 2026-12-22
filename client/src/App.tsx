import { Switch, Route, Link, useLocation } from "wouter";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { AppSidebar } from "@/components/AppSidebar";
import { ThemeToggle } from "@/components/ThemeToggle";
import { Button } from "@/components/ui/button";
import GlobalSearch, { OPEN_SEARCH_EVENT } from "@/components/global/Search";
import { RecordFab } from "@/components/records/RecordFab";
import RecordsPage from "@/pages/records-page";
import { AuthProvider, useAuth } from "@/lib/auth-context";
import { PWAProvider, usePWA } from "@/lib/pwa-context";
import { FarmProvider } from "@/lib/farm-context";
import { RequireAuth } from "@/components/RequireAuth";
import { ScreenErrorBoundary } from "@/components/ScreenErrorBoundary";
import { ChatProvider } from "@/contexts/ChatContext";
import { KeyboardShortcuts } from "@/components/KeyboardShortcuts";
import { FarmSwitcher } from "@/components/FarmSwitcher";
import { OutboxStatus } from "@/components/OutboxStatus";
import { Home as HomeIcon, LogOut, Wifi, WifiOff, Bell, MapPin, Search } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useQuery, useMutation } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import type { Alert } from "@shared/schema";
import { format } from "date-fns";
import { Badge } from "@/components/ui/badge";
import Dashboard from "@/pages/dashboard";
import DashboardOverview from "@/components/dashboard/DashboardOverview";
import ChatPage from "@/pages/chat-page";
import CompliancePage from "@/pages/compliance-page";
import Home from "@/pages/home";
import AnimalsList from "@/pages/animals-list";
import GroupsManagement from "@/pages/groups-management";
import PasturesList from "@/pages/pastures-list";
import PastureRotationPlanner from "@/pages/pasture-rotation-planner";
import MedicinesInventory from "@/pages/medicines-inventory";
import ReproductionPlanner from "@/pages/reproduction-planner";
import AnalyticsDashboard from "@/pages/analytics-dashboard";
import SettingsPage from "@/pages/settings-page";
import AlertsPage from "@/pages/alerts-page";
import LoginPage from "@/pages/login-page";
import NotFound from "@/pages/not-found";
import CheckInPage, { CheckedInPage } from "@/pages/check-in-page";
import OnSitePage from "@/pages/on-site-page";
import { LocationSharer } from "@/components/safety/MySafetyPanel";
import OperationsPage from "@/pages/operations-page";
import VehicleRegistryPage from "@/pages/vehicle-registry-page";
import StockReconciliationPage from "@/pages/stock-reconciliation-page";
import AnimalEventsPage from "@/pages/animal-events-page";
import StockSeasonReportPage from "@/pages/stock-season-report-page";
import FinancialPage from "@/pages/financial-page";
import MilkProductionPage from "@/pages/milk-production-page";
import { ShedPage } from "@/pages/ShedPage";
import JobsPage from "@/pages/jobs-page";
import StaffManagementPage from "@/pages/staff-management-page";
import ContractorManagementPage from "@/pages/contractor-management-page";
import RecurringTasksPage from "@/pages/recurring-tasks-page";
import FarmCalendarPage from "@/pages/farm-calendar-page";
import WeatherPage from "@/pages/weather-page";
import { NotificationCenter } from "@/components/NotificationCenter";
import TimesheetsPage from "@/pages/timesheets-page";
import KanbanPage from "@/pages/kanban-page";
import VaccinationDashboard from "@/pages/vaccination-dashboard";
import HealthMonitoringDashboard from "@/pages/health-monitoring-dashboard";
import ReproductionDashboardNew from "@/pages/reproduction-dashboard";
import VeterinaryDashboard from "@/pages/veterinary-dashboard";
import HealthAnalyticsDashboard from "@/pages/health-analytics-dashboard";
import FieldModeDashboard from "@/pages/field-mode-dashboard";
import AlertsNotificationsDashboard from "@/pages/alerts-notifications-dashboard";
import BatchTreatmentPage from "@/pages/batch-treatment-page";
import LabResultsImportPage from "@/pages/lab-results-import";
import NaitCompliancePage from "@/pages/nait-compliance-page";
import WeightGrowthTrackingPage from "@/pages/weight-growth-tracking";
import SmartGroupsPage from "@/pages/smart-groups-page";
import BulkOperationsPage from "@/pages/bulk-operations-page";
import AnimalTimelinePage from "@/pages/animal-timeline-page";
import AnimalLineagePage from "@/pages/animal-lineage-page";
import AnimalHealthPage from "@/pages/AnimalHealthPage";
import AnimalDetailPage from "@/pages/AnimalDetailPage";
import TaskListPage from "@/pages/TaskListPage";
import EquipmentListPage from "@/pages/EquipmentListPage";
import EquipmentDetailPage from "@/pages/EquipmentDetailPage";
import EquipmentMaintenancePage from "@/pages/EquipmentMaintenancePage";
import EquipmentServiceHistoryPage from "@/pages/EquipmentServiceHistoryPage";
import CompliancePackPage from "@/pages/compliance-pack-page";
import FarmPlanPage from "@/pages/farm-plan-page";
import LandPage from "@/pages/land-page";
import FarmMapPage from "@/pages/farm-map-page";
import FarmReportsPage from "@/pages/farm-reports-page";
import JobPrintPage from "@/pages/job-print-page";
import HazardMapPrintPage from "@/pages/hazard-map-print-page";
import TimesheetReportPage from "@/pages/TimesheetReportPage";
import SafetyReportPage from "@/pages/SafetyReportPage";
import EmergencyPlanPage from "@/pages/emergency-plan-page";
import AnimalReportPage from "@/pages/AnimalReportPage";
import HerdReportsPage from "@/pages/herd-reports-page";
import PastureWalkPage from "@/pages/pasture-walk-page";
import RosterSchedulingPage from "@/pages/roster-scheduling-page";
import QRCodeManagementPage from "@/pages/qr-code-management-page";
import ReportsExportPage from "@/pages/reports-export-page";
import MultiFarmPage from "@/pages/multi-farm-page";
import CSVImportPage from "@/pages/csv-import-page";
import MobileScanner from "@/pages/mobile-scanner";
// Phase overlay imports
import HealthReports from "@/pages/Reports";
import OnboardingWizard from "@/pages/OnboardingWizard";
// Before signing in: sign up, join a farm by invite, password reset, and the legal pages
import SignupPage from "@/pages/signup-page";
import JoinPage from "@/pages/join-page";
import ForgotPasswordPage from "@/pages/forgot-password-page";
import ResetPasswordPage from "@/pages/reset-password-page";
import { PrivacyPage, TermsPage } from "@/pages/legal-pages";
import BillingPage from "@/pages/billing-page";
// An auditor's read-only link to a farm's 12-month audit pack (no sign-in)
import AuditSharePage from "@/pages/audit-share-page";
// A contractor's own pre-qualification form, from the emailed link (no sign-in; P1)
import ContractorFormPage from "@/pages/contractor-form-page";
import ActivityLogPage from "@/pages/activity-log-page";
// Outside people (vet, accountant, auditor, consultant, family): the owner's page and their own (P2)
import OutsideAccessPage from "@/pages/outside-access-page";
import MyAccessPage from "@/pages/my-access-page";
// Keep and cull ranking (X4)
import CowRankingPage from "@/pages/cow-ranking-page";
// Weekly farm report (X5)
import WeeklyReportPage from "@/pages/weekly-report-page";
import PartnersPage from "@/pages/partners-page";
// Satellite pasture layer (X2)
import SatellitePasturePage from "@/pages/satellite-pasture-page";
// Pulse's assistant (X3)
import AssistantPage from "@/pages/assistant-page";
import { GuestRedirect, useGuestAccess } from "@/lib/guest-access";
import { BillingBanner } from "@/components/billing-banner";

// Outside people can't save records, so they get no "+ Record" button
function RecordFabForMembers() {
  const guest = useGuestAccess();
  return guest?.guest ? null : <RecordFab />;
}

// Screens shown on their own, without the app's menu: before signing in, and the legal pages
function isPublicPath(location: string) {
  return location === "/login" || location.startsWith("/visitor-signin/") || location === "/check-in" || location.startsWith("/visitor-checked-in/")
    || location.startsWith("/app/mobile-scanner")
    || ["/signup", "/forgot-password", "/privacy", "/terms"].includes(location)
    || location.startsWith("/join/") || location.startsWith("/reset-password/") || location.startsWith("/audit/")
    || location.startsWith("/contractor-form/");
}

function Router() {
  const [location] = useLocation();
  const isPublicRoute = isPublicPath(location);

  if (isPublicRoute) {
    return (
      <Switch>
        <Route path="/login" component={LoginPage} />
        <Route path="/signup" component={SignupPage} />
        <Route path="/join/:token" component={JoinPage} />
        <Route path="/forgot-password" component={ForgotPasswordPage} />
        <Route path="/reset-password/:token" component={ResetPasswordPage} />
        <Route path="/privacy" component={PrivacyPage} />
        <Route path="/terms" component={TermsPage} />
        <Route path="/visitor-signin/:code" component={CheckInPage} />
        <Route path="/check-in" component={CheckInPage} />
        <Route path="/visitor-checked-in/:id" component={CheckedInPage} />
        <Route path="/audit/:token" component={AuditSharePage} />
        <Route path="/contractor-form/:token" component={ContractorFormPage} />
        <Route path="/app/mobile-scanner" component={MobileScanner} />
        <Route component={NotFound} />
      </Switch>
    );
  }

  return (
    <RequireAuth>
      <GuestRedirect />
      <ScreenErrorBoundary key={location}>
      <Switch>
        <Route path="/" component={DashboardOverview} />
        <Route path="/app" component={DashboardOverview} />
        <Route path="/app/overview" component={DashboardOverview} />
        <Route path="/app/dashboard" component={Dashboard} />
        <Route path="/app/chat" component={ChatPage} />
        <Route path="/app/jobs" component={JobsPage} />
        <Route path="/app/recurring-tasks" component={RecurringTasksPage} />
        <Route path="/app/roster" component={RosterSchedulingPage} />
        <Route path="/app/timesheets" component={TimesheetsPage} />
        <Route path="/app/calendar" component={FarmCalendarPage} />
        <Route path="/app/compliance" component={CompliancePage} />
        <Route path="/app/animals" component={AnimalsList} />
        <Route path="/app/kanban" component={KanbanPage} />
        <Route path="/app/operations" component={OperationsPage} />
        <Route path="/app/operations/vehicles" component={VehicleRegistryPage} />
        <Route path="/app/operations/vehicles/inspections" component={VehicleRegistryPage} />
        <Route path="/app/operations/visitors" component={OnSitePage} />
        <Route path="/app/on-site" component={OnSitePage} />
        <Route path="/app/operations/qrcodes" component={QRCodeManagementPage} />
        <Route path="/app/operations/staff" component={StaffManagementPage} />
        <Route path="/app/operations/contractors" component={ContractorManagementPage} />
        <Route path="/app/operations/roster" component={RosterSchedulingPage} />
        <Route path="/app/safety" component={CompliancePage} />
        <Route path="/app/emergency" component={EmergencyPlanPage} />
        <Route path="/app/people" component={StaffManagementPage} />
        <Route path="/app/reports" component={ReportsExportPage} />
        <Route path="/app/weather" component={WeatherPage} />
        <Route path="/app/farm-compliance" component={CompliancePackPage} />
        <Route path="/app/farm-plan" component={FarmPlanPage} />
        <Route path="/app/nait" component={NaitCompliancePage} />
        <Route path="/app/treatments/:section?" component={Home} />
        <Route path="/app/batch-treatment" component={BatchTreatmentPage} />
        <Route path="/app/import" component={CSVImportPage} />
        <Route path="/app/animals-in-out" component={AnimalEventsPage} />
        <Route path="/app/stock-reconciliation" component={StockReconciliationPage} />
        <Route path="/app/stock-reconciliation/seasons/:id/report" component={StockSeasonReportPage} />
        <Route path="/app/groups" component={GroupsManagement} />
        <Route path="/app/pastures" component={PasturesList} />
        <Route path="/app/pasture-rotation" component={PastureRotationPlanner} />
        <Route path="/app/pasture-walk" component={PastureWalkPage} />
        <Route path="/app/land" component={LandPage} />
        <Route path="/app/medicines" component={MedicinesInventory} />
        <Route path="/app/reproduction" component={ReproductionPlanner} />
        <Route path="/app/reproduction-management" component={ReproductionDashboardNew} />
        <Route path="/app/vaccination" component={VaccinationDashboard} />
        <Route path="/app/health-monitoring" component={HealthMonitoringDashboard} />
        <Route path="/app/veterinary" component={VeterinaryDashboard} />
        <Route path="/app/lab-results" component={LabResultsImportPage} />
        <Route path="/app/health-analytics" component={HealthAnalyticsDashboard} />
        <Route path="/app/field-mode" component={FieldModeDashboard} />
        <Route path="/app/smart-alerts" component={AlertsNotificationsDashboard} />
        <Route path="/app/weight-growth" component={WeightGrowthTrackingPage} />
        <Route path="/app/smart-groups" component={SmartGroupsPage} />
        <Route path="/app/bulk-operations" component={BulkOperationsPage} />
        <Route path="/app/animals/:animalId/timeline" component={AnimalTimelinePage} />
        <Route path="/app/animals/:animalId/lineage" component={AnimalLineagePage} />
        <Route path="/app/animals/:animalId/health" component={AnimalHealthPage} />
        <Route path="/app/animals/:id" component={AnimalDetailPage} />
        <Route path="/app/herd-reports" component={HerdReportsPage} />
        <Route path="/app/tasks" component={TaskListPage} />
        <Route path="/app/records" component={RecordsPage} />
        <Route path="/app/farm-map" component={FarmMapPage} />
        <Route path="/app/farm-map/reports" component={FarmReportsPage} />
        <Route path="/app/farm-map/jobs/:id/print" component={JobPrintPage} />
        <Route path="/app/farm-map/hazards/print" component={HazardMapPrintPage} />
        <Route path="/app/equipment" component={EquipmentListPage} />
        <Route path="/app/equipment/maintenance" component={EquipmentMaintenancePage} />
        <Route path="/app/equipment/history" component={EquipmentServiceHistoryPage} />
        <Route path="/app/equipment/:id" component={EquipmentDetailPage} />
        <Route path="/app/compliance-overview" component={CompliancePackPage} />
        <Route path="/app/reports/timesheets" component={TimesheetReportPage} />
        <Route path="/app/reports/safety" component={SafetyReportPage} />
        <Route path="/app/reports/animals" component={AnimalReportPage} />
        <Route path="/app/analytics" component={AnalyticsDashboard} />
        <Route path="/app/financial" component={FinancialPage} />
        <Route path="/app/milk-production" component={MilkProductionPage} />
        <Route path="/app/nait-compliance" component={NaitCompliancePage} />
        <Route path="/app/shed" component={ShedPage} />
        <Route path="/app/settings" component={SettingsPage} />
        <Route path="/app/alerts" component={AlertsPage} />
        <Route path="/app/multi-farm" component={MultiFarmPage} />
        {/* Phase overlay routes */}
        <Route path="/app/health/medicines" component={MedicinesInventory} />
        <Route path="/app/health/inventory" component={MedicinesInventory} />
        <Route path="/app/health/reports" component={HealthReports} />
        <Route path="/app/setup" component={OnboardingWizard} />
        <Route path="/app/billing" component={BillingPage} />
        <Route path="/app/activity" component={ActivityLogPage} />
        <Route path="/app/outside-access" component={OutsideAccessPage} />
        <Route path="/app/my-access" component={MyAccessPage} />
        <Route path="/app/cow-ranking" component={CowRankingPage} />
        <Route path="/app/weekly-report" component={WeeklyReportPage} />
        <Route path="/app/partners" component={PartnersPage} />
        <Route path="/app/satellite-pasture" component={SatellitePasturePage} />
        <Route path="/app/assistant" component={AssistantPage} />
        <Route component={NotFound} />
      </Switch>
      </ScreenErrorBoundary>
    </RequireAuth>
  );
}

function AlertsNotification() {
  const { data: alerts = [], isLoading } = useQuery<Alert[]>({
    queryKey: ['/api/alerts'],
    refetchInterval: 60000,
  });

  const dismissAlertMutation = useMutation({
    mutationFn: async (alertId: string) => {
      return await apiRequest(`/api/alerts/${alertId}/dismiss`, 'PUT', {});
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/alerts'] });
    },
  });

  const activeAlerts = alerts.filter(alert => !alert.dismissedAt);

  const getAlertColor = (severity: string) => {
    switch (severity) {
      case 'critical': return 'destructive';
      case 'high': return 'default';
      case 'medium': return 'secondary';
      default: return 'outline';
    }
  };

  const getAlertIcon = (type: string) => {
    return '•';
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          data-testid="button-alerts"
          title={`${activeAlerts.length} active alerts`}
        >
          <Bell className="h-5 w-5" strokeWidth={1.5} />
          {activeAlerts.length > 0 && (
            <span className="absolute -top-1 -right-1 inline-flex items-center justify-center min-w-5 h-5 px-1 text-xs font-medium bg-red-500 text-white rounded-full" data-testid="badge-alerts-count">
              {activeAlerts.length}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-96 p-0" align="end">
        <div className="p-4 border-b">
          <h3 className="font-semibold">Alerts</h3>
        </div>
        <div className="max-h-96 overflow-y-auto">
          {isLoading ? (
            <div className="p-4 text-sm text-muted-foreground">Loading alerts...</div>
          ) : activeAlerts.length === 0 ? (
            <div className="p-4 text-sm text-muted-foreground">No active alerts</div>
          ) : (
            <div className="divide-y">
              {activeAlerts.map((alert) => (
                <div key={alert.id} className="p-4 space-y-2" data-testid={`alert-item-${alert.id}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex-1 space-y-1">
                      <div className="flex items-center gap-2">
                        <Badge variant={getAlertColor(alert.severity) as any} className="text-xs" data-testid={`badge-severity-${alert.id}`}>
                          {alert.severity}
                        </Badge>
                        <span className="text-xs text-muted-foreground" data-testid={`text-alert-type-${alert.id}`}>{alert.type.replace(/_/g, ' ')}</span>
                      </div>
                      <p className="text-sm font-medium" data-testid={`text-alert-message-${alert.id}`}>{alert.message}</p>
                      {alert.animalId && (
                        <p className="text-xs text-muted-foreground" data-testid={`text-animal-id-${alert.id}`}>Animal ID: {alert.animalId}</p>
                      )}
                      <p className="text-xs text-muted-foreground" data-testid={`text-alert-time-${alert.id}`}>
                        {format(new Date(alert.createdAt), 'MMM d, yyyy h:mm a')}
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => dismissAlertMutation.mutate(alert.id)}
                      data-testid={`button-dismiss-alert-${alert.id}`}
                    >
                      Dismiss
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
        {activeAlerts.length > 0 && (
          <div className="p-3 border-t">
            <Button asChild variant="ghost" size="sm" className="w-full" data-testid="button-view-all-alerts">
              <Link href="/app/smart-alerts">View All Alerts</Link>
            </Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function AppHeader() {
  const { user, signOut } = useAuth();
  const { isOnline, canInstall, installApp } = usePWA();
  const [, setLocation] = useLocation();

  const handleLogout = async () => {
    await signOut();
    setLocation("/login");
  };

  return (
    <header className="flex items-center justify-between h-16 px-4 border-b border-pulse-200 bg-white shadow-sm">
      <div className="flex items-center gap-2">
        <SidebarTrigger data-testid="button-sidebar-toggle" className="h-12 w-12" />
        <Button
          asChild
          variant="ghost"
          size="default"
          data-testid="button-return-home"
          title="Return to Dashboard"
          className="gap-2"
        >
          <Link href="/">
            <HomeIcon className="h-5 w-5" strokeWidth={1.5} />
            <span className="hidden md:inline font-medium">Dashboard</span>
          </Link>
        </Button>
        <div className="hidden md:block border-l h-6 mx-2" />
        <FarmSwitcher />
      </div>
      <div className="flex items-center gap-3">
        <Button
          variant="ghost"
          size="icon"
          aria-label="Search the farm"
          title="Search (Ctrl K)"
          onClick={() => window.dispatchEvent(new Event(OPEN_SEARCH_EVENT))}
          data-testid="button-search"
        >
          <Search className="h-5 w-5" strokeWidth={1.5} />
        </Button>
        <NotificationCenter />
        <AlertsNotification />
        <div className="flex items-center gap-1.5">
          {isOnline ? (
            <div title="Online">
              <Wifi className="h-4 w-4 text-pulse-forest" data-testid="icon-online" />
            </div>
          ) : (
            <div title="Offline - Changes will sync when reconnected">
              <WifiOff className="h-4 w-4 text-red-500" data-testid="icon-offline" />
            </div>
          )}
          <OutboxStatus />
        </div>
        {user && (
          <span className="text-sm text-muted-foreground hidden md:inline">
            {user.name}
          </span>
        )}
        <span className="text-sm text-muted-foreground hidden md:inline">Pulse Farm Management</span>
        {canInstall && (
          <Button
            variant="default"
            size="sm"
            onClick={installApp}
            title="Install Pulse on your device"
            data-testid="button-install-app"
            className="hidden md:inline-flex"
          >
            Install App
          </Button>
        )}
        {user && (
          <Button
            variant="ghost"
            size="icon"
            onClick={handleLogout}
            title="Sign out"
            data-testid="button-logout"
          >
            <LogOut className="h-5 w-5" strokeWidth={1.5} />
          </Button>
        )}
        <ThemeToggle />
      </div>
    </header>
  );
}

function AppShell() {
  const [location] = useLocation();
  const { isAuthenticated, isLoading } = useAuth();
  const isPublicRoute = isPublicPath(location) && !location.startsWith("/app/mobile-scanner");
  const style = {
    "--sidebar-width": "20rem",
    "--sidebar-width-icon": "4rem",
  };

  if (isPublicRoute) {
    return (
      <>
        <Router />
        <Toaster position="bottom-right" />
      </>
    );
  }

  if (isLoading || !isAuthenticated) {
    return (
      <>
        <Router />
        <Toaster position="bottom-right" />
      </>
    );
  }

  return (
    <>
      <SidebarProvider defaultOpen={false} style={style as React.CSSProperties}>
        <div className="flex h-screen w-full app-background">
          <AppSidebar />
          <div className="flex flex-col flex-1 overflow-hidden min-w-0">
            <AppHeader />
            <BillingBanner />
            <main className="flex-1 overflow-auto">
              <Router />
            </main>
          </div>
        </div>
      </SidebarProvider>
      <GlobalSearch />
      <RecordFabForMembers />
      <KeyboardShortcuts />
      <LocationSharer />
      {/* Sit above the floating Record button */}
      <Toaster position="bottom-right" offset={96} />
    </>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <PWAProvider>
        <AuthProvider>
          <FarmProvider>
            <ChatProvider>
              <TooltipProvider>
                <AppShell />
              </TooltipProvider>
            </ChatProvider>
          </FarmProvider>
        </AuthProvider>
      </PWAProvider>
    </QueryClientProvider>
  );
}

export default App;
