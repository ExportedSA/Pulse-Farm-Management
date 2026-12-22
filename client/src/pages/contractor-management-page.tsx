import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { 
  Building2, 
  UserPlus, 
  Search, 
  Phone, 
  Mail, 
  MapPin,
  Calendar, 
  FileCheck,
  AlertTriangle,
  CheckCircle,
  XCircle,
  FileText,
  Star,
  StarHalf,
  Shield,
  Clock,
  DollarSign,
  ExternalLink,
  Upload
} from 'lucide-react';
import { pulseGet, pulsePost, pulsePut } from '@/lib/pulseApi';
import { toast } from 'sonner';
import { PrequalPanel, RequirementsCard } from '@/components/contractors/ContractorPrequal';

interface Contractor {
  id: string;
  companyName: string;
  contactName?: string;
  email?: string;
  phone?: string;
  address?: string;
  serviceType?: string;
  taxNumber?: string;
  insuranceProvider?: string;
  insurancePolicyNumber?: string;
  insuranceExpiryDate?: string;
  healthSafetyPlanUrl?: string;
  preQualificationStatus?: string;
  preQualificationDate?: string;
  preQualificationExpiryDate?: string;
  rating?: number;
  notes?: string;
  isActive: boolean;
  documents?: ContractorDocument[];
  recentWork?: WorkRecord[];
}

interface ContractorDocument {
  id: string;
  contractorId: string;
  documentType: string;
  documentName: string;
  documentUrl?: string;
  expiryDate?: string;
  isVerified: boolean;
  verifiedAt?: string;
}

interface WorkRecord {
  id: string;
  contractorId: string;
  date: string;
  description: string;
  location?: string;
  hoursWorked?: string;
  cost?: string;
  invoiceNumber?: string;
  status: string;
}

const SERVICE_TYPES = [
  { value: 'fencing', label: 'Fencing' },
  { value: 'shearing', label: 'Shearing' },
  { value: 'veterinary', label: 'Veterinary' },
  { value: 'transport', label: 'Transport' },
  { value: 'earthworks', label: 'Earthworks' },
  { value: 'spraying', label: 'Spraying' },
  { value: 'fertilizer', label: 'Fertilizer Application' },
  { value: 'electrical', label: 'Electrical' },
  { value: 'plumbing', label: 'Plumbing' },
  { value: 'building', label: 'Building/Construction' },
  { value: 'other', label: 'Other' },
];

export default function ContractorManagementPage() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [serviceFilter, setServiceFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [selectedContractor, setSelectedContractor] = useState<Contractor | null>(null);
  const [isAddContractorOpen, setIsAddContractorOpen] = useState(false);
  const [isAddWorkOpen, setIsAddWorkOpen] = useState(false);

  // Fetch contractors
  const { data: contractors = [], isLoading } = useQuery({
    queryKey: ['contractors'],
    queryFn: () => pulseGet<Contractor[]>('/contractors'),
  });

  // Filter contractors
  const filteredContractors = contractors.filter(c => {
    const matchesSearch = !searchQuery || 
      c.companyName.toLowerCase().includes(searchQuery.toLowerCase()) ||
      c.contactName?.toLowerCase().includes(searchQuery.toLowerCase()) ||
      c.email?.toLowerCase().includes(searchQuery.toLowerCase());
    
    const matchesService = serviceFilter === 'all' || c.serviceType === serviceFilter;
    const matchesStatus = statusFilter === 'all' || c.preQualificationStatus === statusFilter;
    
    return matchesSearch && matchesService && matchesStatus;
  });

  // Stats
  const approvedContractors = contractors.filter(c => c.preQualificationStatus === 'approved').length;
  const pendingContractors = contractors.filter(c => c.preQualificationStatus === 'pending').length;
  const expiredContractors = contractors.filter(c => c.preQualificationStatus === 'expired').length;

  const getStatusBadge = (status?: string) => {
    const styles: Record<string, string> = {
      approved: 'bg-green-100 text-green-800',
      pending: 'bg-yellow-100 text-yellow-800',
      submitted: 'bg-blue-100 text-blue-800',
      rejected: 'bg-red-100 text-red-800',
      expired: 'bg-gray-100 text-gray-800',
    };
    return (
      <Badge className={styles[status || 'pending'] || 'bg-gray-100 text-gray-800'}>
        {status?.charAt(0).toUpperCase() + (status?.slice(1) || '')}
      </Badge>
    );
  };

  const getServiceLabel = (type?: string) => {
    return SERVICE_TYPES.find(s => s.value === type)?.label || type || 'Unknown';
  };

  const renderStars = (rating?: number) => {
    if (!rating) return <span className="text-gray-400 text-sm">No rating</span>;
    return (
      <div className="flex items-center gap-0.5">
        {[1, 2, 3, 4, 5].map(i => (
          <Star 
            key={i} 
            className={`h-4 w-4 ${i <= rating ? 'text-yellow-400 fill-yellow-400' : 'text-gray-300'}`} 
          />
        ))}
      </div>
    );
  };

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold text-gray-900">Contractor Management</h1>
          <p className="text-gray-500 mt-1">Manage contractors, pre-qualification, and work records</p>
        </div>
        <Button onClick={() => setIsAddContractorOpen(true)} className="bg-pulse-forest hover:bg-pulse-forest-dark">
          <UserPlus className="h-4 w-4 mr-2" />
          Add Contractor
        </Button>
      </div>

      {/* Stats Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-500">Total Contractors</p>
                <p className="text-2xl font-bold">{contractors.length}</p>
              </div>
              <Building2 className="h-8 w-8 text-pulse-forest" />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-500">Approved</p>
                <p className="text-2xl font-bold text-green-600">{approvedContractors}</p>
              </div>
              <CheckCircle className="h-8 w-8 text-green-500" />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-500">Pending Review</p>
                <p className="text-2xl font-bold text-yellow-600">{pendingContractors}</p>
              </div>
              <Clock className="h-8 w-8 text-yellow-500" />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-500">Expired/Rejected</p>
                <p className="text-2xl font-bold text-red-600">{expiredContractors}</p>
              </div>
              <AlertTriangle className="h-8 w-8 text-red-500" />
            </div>
          </CardContent>
        </Card>
      </div>

      <RequirementsCard serviceTypes={SERVICE_TYPES} />

      {/* Filters */}
      <div className="flex gap-4 items-center">
        <div className="relative flex-1 max-w-md">
          <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 h-4 w-4" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search contractors..."
            className="pl-10"
          />
        </div>
        <Select value={serviceFilter} onValueChange={setServiceFilter}>
          <SelectTrigger className="w-48">
            <SelectValue placeholder="Service Type" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Services</SelectItem>
            {SERVICE_TYPES.map(type => (
              <SelectItem key={type.value} value={type.value}>{type.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-40">
            <SelectValue placeholder="Status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="approved">Approved</SelectItem>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="submitted">Waiting for approval</SelectItem>
            <SelectItem value="rejected">Rejected</SelectItem>
            <SelectItem value="expired">Expired</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Contractors Grid */}
      {isLoading ? (
        <div className="text-center py-8">Loading contractors...</div>
      ) : filteredContractors.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center">
            <Building2 className="h-12 w-12 mx-auto text-gray-400 mb-4" />
            <p className="text-gray-500">No contractors found</p>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredContractors.map(contractor => (
            <Card 
              key={contractor.id} 
              className="hover:shadow-lg transition-shadow cursor-pointer"
              onClick={() => setSelectedContractor(contractor)}
            >
              <CardContent className="pt-6">
                <div className="space-y-4">
                  <div className="flex items-start justify-between">
                    <div>
                      <h3 className="font-semibold text-gray-900">{contractor.companyName}</h3>
                      <p className="text-sm text-gray-500">{contractor.contactName}</p>
                    </div>
                    {getStatusBadge(contractor.preQualificationStatus)}
                  </div>
                  
                  <div className="flex items-center gap-2">
                    <Badge variant="outline">{getServiceLabel(contractor.serviceType)}</Badge>
                    {renderStars(contractor.rating)}
                  </div>

                  <div className="space-y-2 text-sm text-gray-500">
                    {contractor.phone && (
                      <div className="flex items-center gap-2">
                        <Phone className="h-4 w-4" />
                        {contractor.phone}
                      </div>
                    )}
                    {contractor.email && (
                      <div className="flex items-center gap-2">
                        <Mail className="h-4 w-4" />
                        {contractor.email}
                      </div>
                    )}
                  </div>

                  {contractor.insuranceExpiryDate && (
                    <div className="flex items-center gap-2 text-xs">
                      <Shield className="h-3 w-3" />
                      <span className={
                        new Date(contractor.insuranceExpiryDate) < new Date() 
                          ? 'text-red-600' 
                          : 'text-gray-500'
                      }>
                        Insurance expires: {new Date(contractor.insuranceExpiryDate).toLocaleDateString()}
                      </span>
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Contractor Detail Dialog */}
      <Dialog open={!!selectedContractor} onOpenChange={() => setSelectedContractor(null)}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Contractor Details</DialogTitle>
          </DialogHeader>
          {selectedContractor && (
            <Tabs defaultValue="details">
              <TabsList>
                <TabsTrigger value="details">Details</TabsTrigger>
                <TabsTrigger value="documents">Pre-qualification</TabsTrigger>
                <TabsTrigger value="work">Work History</TabsTrigger>
              </TabsList>

              <TabsContent value="details" className="space-y-6 mt-4">
                <div className="flex items-start justify-between">
                  <div>
                    <h2 className="text-xl font-semibold">{selectedContractor.companyName}</h2>
                    <p className="text-gray-500">{selectedContractor.contactName}</p>
                    <div className="flex items-center gap-2 mt-2">
                      {getStatusBadge(selectedContractor.preQualificationStatus)}
                      <Badge variant="outline">{getServiceLabel(selectedContractor.serviceType)}</Badge>
                    </div>
                  </div>
                  {renderStars(selectedContractor.rating)}
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label className="text-gray-500">Email</Label>
                    <p>{selectedContractor.email || '-'}</p>
                  </div>
                  <div>
                    <Label className="text-gray-500">Phone</Label>
                    <p>{selectedContractor.phone || '-'}</p>
                  </div>
                  <div className="col-span-2">
                    <Label className="text-gray-500">Address</Label>
                    <p>{selectedContractor.address || '-'}</p>
                  </div>
                  <div>
                    <Label className="text-gray-500">Tax Number (IRD/GST)</Label>
                    <p>{selectedContractor.taxNumber || '-'}</p>
                  </div>
                </div>

                <div className="border-t pt-4">
                  <h3 className="font-semibold mb-3">Insurance Details</h3>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <Label className="text-gray-500">Provider</Label>
                      <p>{selectedContractor.insuranceProvider || '-'}</p>
                    </div>
                    <div>
                      <Label className="text-gray-500">Policy Number</Label>
                      <p>{selectedContractor.insurancePolicyNumber || '-'}</p>
                    </div>
                    <div>
                      <Label className="text-gray-500">Expiry Date</Label>
                      <p className={
                        selectedContractor.insuranceExpiryDate && new Date(selectedContractor.insuranceExpiryDate) < new Date()
                          ? 'text-red-600 font-medium'
                          : ''
                      }>
                        {selectedContractor.insuranceExpiryDate 
                          ? new Date(selectedContractor.insuranceExpiryDate).toLocaleDateString()
                          : '-'}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="border-t pt-4">
                  <h3 className="font-semibold mb-3">Pre-Qualification</h3>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <Label className="text-gray-500">Status</Label>
                      <div className="mt-1">{getStatusBadge(selectedContractor.preQualificationStatus)}</div>
                    </div>
                    <div>
                      <Label className="text-gray-500">Approved Date</Label>
                      <p>{selectedContractor.preQualificationDate 
                        ? new Date(selectedContractor.preQualificationDate).toLocaleDateString()
                        : '-'}</p>
                    </div>
                    <div>
                      <Label className="text-gray-500">Expiry Date</Label>
                      <p>{selectedContractor.preQualificationExpiryDate 
                        ? new Date(selectedContractor.preQualificationExpiryDate).toLocaleDateString()
                        : '-'}</p>
                    </div>
                  </div>
                </div>

              </TabsContent>

              <TabsContent value="documents" className="mt-4">
                <PrequalPanel contractorId={selectedContractor.id} />
              </TabsContent>

              <TabsContent value="work" className="mt-4">
                <div className="space-y-4">
                  <div className="flex justify-between items-center">
                    <h3 className="font-semibold">Work History</h3>
                    <Button size="sm" onClick={() => setIsAddWorkOpen(true)}>
                      <DollarSign className="h-4 w-4 mr-2" />
                      Add Work Record
                    </Button>
                  </div>
                  
                  <div className="text-center py-8 text-gray-500">
                    <Clock className="h-12 w-12 mx-auto text-gray-400 mb-4" />
                    <p>No work records yet</p>
                  </div>
                </div>
              </TabsContent>
            </Tabs>
          )}
        </DialogContent>
      </Dialog>

      {/* Add Contractor Dialog */}
      <AddContractorDialog open={isAddContractorOpen} onOpenChange={setIsAddContractorOpen}
        onAdded={() => queryClient.invalidateQueries({ queryKey: ['contractors'] })} />
    </div>
  );
}

const EMPTY_CONTRACTOR = {
  companyName: '', contactName: '', serviceType: '', email: '', phone: '', address: '', taxNumber: '',
  insuranceProvider: '', insurancePolicyNumber: '', insuranceExpiryDate: '', notes: '',
};

function AddContractorDialog({ open, onOpenChange, onAdded }: { open: boolean; onOpenChange: (o: boolean) => void; onAdded: () => void }) {
  const [form, setForm] = useState(EMPTY_CONTRACTOR);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof EMPTY_CONTRACTOR) => (e: { target: { value: string } }) => setForm(f => ({ ...f, [k]: e.target.value }));

  async function save() {
    if (!form.companyName.trim()) return toast.error('Give the company name');
    setBusy(true);
    try {
      // Empty fields are left out rather than saved as blanks
      const body = Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
      const res = await fetch('/api/contractors', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(result.error ?? 'The contractor was not saved');
      toast.success('Contractor added');
      setForm(EMPTY_CONTRACTOR);
      onAdded();
      onOpenChange(false);
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add Contractor</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <Label htmlFor="ac-company">Company Name *</Label>
            <Input id="ac-company" placeholder="Company name" value={form.companyName} onChange={set('companyName')} />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="ac-contact">Contact Name</Label>
              <Input id="ac-contact" placeholder="Contact person" value={form.contactName} onChange={set('contactName')} />
            </div>
            <div>
              <Label>Service Type</Label>
              <Select value={form.serviceType} onValueChange={v => setForm(f => ({ ...f, serviceType: v }))}>
                <SelectTrigger aria-label="Service type">
                  <SelectValue placeholder="Select service" />
                </SelectTrigger>
                <SelectContent>
                  {SERVICE_TYPES.map(type => (
                    <SelectItem key={type.value} value={type.value}>{type.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="ac-email">Email</Label>
              <Input id="ac-email" type="email" placeholder="email@company.com" value={form.email} onChange={set('email')} />
            </div>
            <div>
              <Label htmlFor="ac-phone">Phone</Label>
              <Input id="ac-phone" placeholder="027 123 4567" value={form.phone} onChange={set('phone')} />
            </div>
          </div>
          <div>
            <Label htmlFor="ac-address">Address</Label>
            <Textarea id="ac-address" placeholder="Full address" value={form.address} onChange={set('address')} />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <Label htmlFor="ac-tax">Tax Number (IRD/GST)</Label>
              <Input id="ac-tax" placeholder="123-456-789" value={form.taxNumber} onChange={set('taxNumber')} />
            </div>
          </div>
          <div className="border-t pt-4">
            <h4 className="font-medium mb-3">Insurance Details</h4>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="ac-ins">Insurance Provider</Label>
                <Input id="ac-ins" placeholder="Provider name" value={form.insuranceProvider} onChange={set('insuranceProvider')} />
              </div>
              <div>
                <Label htmlFor="ac-policy">Policy Number</Label>
                <Input id="ac-policy" placeholder="Policy number" value={form.insurancePolicyNumber} onChange={set('insurancePolicyNumber')} />
              </div>
              <div>
                <Label htmlFor="ac-ins-exp">Expiry Date</Label>
                <Input id="ac-ins-exp" type="date" value={form.insuranceExpiryDate} onChange={set('insuranceExpiryDate')} />
              </div>
            </div>
          </div>
          <div>
            <Label htmlFor="ac-notes">Notes</Label>
            <Textarea id="ac-notes" placeholder="Additional notes..." value={form.notes} onChange={set('notes')} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button className="bg-pulse-forest" disabled={busy} onClick={save}>Add Contractor</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
