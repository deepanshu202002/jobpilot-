import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { FACT_KINDS, type FactKind, type ProfilePreferences } from '@jobpilot/shared';
import { apiClient } from '../api/client.js';
import { Badge } from '../components/ui/Badge.js';
import { Button } from '../components/ui/Button.js';
import { Card } from '../components/ui/Card.js';
import { Input, Textarea } from '../components/ui/Input.js';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States.js';
import { TagInput } from '../components/ui/TagInput.js';
import { useUiStore } from '../store/ui.js';

const ROLE_SUGGESTIONS = [
  'Full Stack Developer',
  'Software Engineer',
  'AI/ML Engineer',
  'Backend Engineer',
  'Frontend Engineer',
  'DevOps Engineer',
  'Cloud Engineer',
  'Associate Product Manager',
] as const;

const CITY_SUGGESTIONS = [
  'Remote',
  'Bengaluru',
  'Hyderabad',
  'Pune',
  'Mumbai',
  'Delhi NCR',
  'Gurugram',
  'Noida',
  'Chennai',
  'San Francisco',
  'New York',
  'London',
] as const;

const SENIORITY_SUGGESTIONS = [
  'Intern',
  'Fresher / Entry-level',
  'Junior (1-2 yrs)',
  'Mid-level',
  'Senior',
] as const;

const DEAL_BREAKER_SUGGESTIONS = [
  'Unpaid',
  'Security clearance required',
  'Bond / service agreement',
  'Cold calling',
] as const;

const EXPERIENCE_PRESETS = [
  { label: '0 yrs (Fresher)', value: '0' },
  { label: '0.5 yr (Intern)', value: '0.5' },
  { label: '1 yr', value: '1' },
  { label: '2 yrs', value: '2' },
  { label: '3 yrs', value: '3' },
  { label: '5 yrs', value: '5' },
] as const;

export function ProfilePage() {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);

  const profileQuery = useQuery({ queryKey: ['profile'], queryFn: apiClient.getProfile });
  const prefsQuery = useQuery({ queryKey: ['preferences'], queryFn: apiClient.getPreferences });
  const factsQuery = useQuery({ queryKey: ['facts'], queryFn: () => apiClient.getFacts() });
  const intelligenceQuery = useQuery({
    queryKey: ['profileIntelligence'],
    queryFn: apiClient.getProfileIntelligence,
  });
  const learnedQuery = useQuery({
    queryKey: ['learnedProfileProposals'],
    queryFn: apiClient.getLearnedProfileProposals,
  });

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [location, setLocation] = useState('');
  const [github, setGithub] = useState('');
  const [linkedin, setLinkedin] = useState('');

  const [yearsOfExperience, setYearsOfExperience] = useState<string>('');
  const [targetRoles, setTargetRoles] = useState<string[]>([]);
  const [seniority, setSeniority] = useState<string[]>([]);
  const [locations, setLocations] = useState<string[]>([]);
  const [remotePreference, setRemotePreference] =
    useState<ProfilePreferences['remotePreference']>('any');
  const [dealBreakers, setDealBreakers] = useState<string[]>([]);
  const [blockedCompanies, setBlockedCompanies] = useState<string[]>([]);
  const [workAuth, setWorkAuth] = useState('');
  const [minSalary, setMinSalary] = useState('');
  const [salaryCurrency, setSalaryCurrency] = useState('USD');
  const [maxJobAgeDays, setMaxJobAgeDays] = useState<string>('30');
  const [scoreThreshold, setScoreThreshold] = useState('75');
  const [reviewThreshold, setReviewThreshold] = useState('55');
  const [borderlineBand, setBorderlineBand] = useState('8');
  const [dailyProactiveCap, setDailyProactiveCap] = useState('6');
  const [maxYearsGap, setMaxYearsGap] = useState('1');
  const [excludedTitleKeywords, setExcludedTitleKeywords] = useState<string[]>([]);
  const [employmentTypes, setEmploymentTypes] = useState<string[]>(['full_time']);
  const [countInternshipsAsExp, setCountInternshipsAsExp] = useState(false);
  const [countProjectsAsExp, setCountProjectsAsExp] = useState(false);
  const [highRecallMode, setHighRecallMode] = useState(true);
  const [dailyCap, setDailyCap] = useState('10');

  const [newFactKind, setNewFactKind] = useState<FactKind>('experience');
  const [newFactText, setNewFactText] = useState('');
  const [filterKind, setFilterKind] = useState<FactKind | 'all'>('all');

  useEffect(() => {
    const p = profileQuery.data?.profile;
    if (p) {
      setFullName(p.fullName);
      setEmail(p.email);
      setPhone(p.phone);
      setLocation(p.location);
      setGithub(p.links.github ?? '');
      setLinkedin(p.links.linkedin ?? '');
    }
  }, [profileQuery.data]);

  useEffect(() => {
    const prefs = prefsQuery.data?.preferences;
    if (prefs) {
      setYearsOfExperience(
        prefs.yearsOfExperience !== null && prefs.yearsOfExperience !== undefined
          ? String(prefs.yearsOfExperience)
          : '',
      );
      setTargetRoles(prefs.targetRoles);
      setSeniority(prefs.seniority);
      setLocations(prefs.locations);
      setRemotePreference(prefs.remotePreference);
      setDealBreakers(prefs.dealBreakers);
      setBlockedCompanies(prefs.blockedCompanies ?? []);
      setWorkAuth(prefs.workAuthorization);
      setMinSalary(prefs.minSalary !== null ? String(prefs.minSalary) : '');
      setSalaryCurrency(prefs.salaryCurrency || 'USD');
      setMaxJobAgeDays(
        prefs.maxJobAgeDays !== null && prefs.maxJobAgeDays !== undefined
          ? String(prefs.maxJobAgeDays)
          : '',
      );
      setScoreThreshold(String(prefs.scoreThreshold));
      setReviewThreshold(String(prefs.reviewThreshold ?? 55));
      setBorderlineBand(String(prefs.borderlineBand ?? 8));
      setDailyProactiveCap(String(prefs.dailyProactiveCap ?? 6));
      setMaxYearsGap(String(prefs.maxYearsGap ?? 1));
      setExcludedTitleKeywords(prefs.excludedTitleKeywords ?? []);
      setEmploymentTypes(prefs.employmentTypes ?? ['full_time']);
      setCountInternshipsAsExp(Boolean(prefs.countInternshipsAsExperience));
      setCountProjectsAsExp(Boolean(prefs.countProjectsAsExperience));
      setHighRecallMode(prefs.highRecallMode !== false);
      setDailyCap(String(prefs.dailyApplicationCap));
    }
  }, [prefsQuery.data]);

  const saveProfileMutation = useMutation({
    mutationFn: async () => {
      await apiClient.saveProfile({
        fullName: fullName.trim() || 'Jobpilot User',
        email: email.trim(),
        phone: phone.trim(),
        location: location.trim(),
        links: {
          github: github.trim() || undefined,
          linkedin: linkedin.trim() || undefined,
        },
      });
      const parsedExp =
        yearsOfExperience.trim() === ''
          ? null
          : Math.max(0, Math.min(50, Number(yearsOfExperience)));
      const parsedMinSalary =
        minSalary.trim() === '' ? null : Math.max(0, Math.round(Number(minSalary)));

      const existing = prefsQuery.data?.preferences;
      const basePrefs: ProfilePreferences = existing ?? {
        targetRoles: [],
        roleResumeMap: {},
        locations: [],
        remotePreference: 'any',
        seniority: [],
        yearsOfExperience: null,
        maxYearsGap: 1,
        countInternshipsAsExperience: false,
        countProjectsAsExperience: false,
        roleSynonyms: {},
        excludedTitleKeywords: [],
        employmentTypes: ['full_time'],
        maxJobAgeDays: 30,
        scraperSlowMode: false,
        scraperActiveHoursStart: null,
        scraperActiveHoursEnd: null,
        minSalary: null,
        salaryCurrency: 'USD',
        dealBreakers: [],
        blockedCompanies: [],
        workAuthorization: '',
        scoreThreshold: 75,
        reviewThreshold: 55,
        borderlineBand: 8,
        highRecallMode: true,
        dailyApplicationCap: 10,
        dailyOutreachCap: 5,
        scheduleCron: 'interval:45m',
        approvalExpiryHours: 48,
        liveMode: false,
        autoApplyEnabled: false,
        autoApplyMinScore: 85,
        localOnlyMode: false,
        enabledSources: [
          'remotive',
          'greenhouse',
          'lever',
          'ashby',
          'arbeitnow',
          'himalayas',
          'jobicy',
          'remoteok',
        ],
      };

      await apiClient.savePreferences({
        ...basePrefs,
        yearsOfExperience:
          parsedExp !== null && Number.isNaN(parsedExp) ? basePrefs.yearsOfExperience : parsedExp,
        targetRoles,
        seniority,
        locations,
        remotePreference,
        dealBreakers,
        blockedCompanies,
        workAuthorization: workAuth.trim(),
        minSalary:
          parsedMinSalary !== null && Number.isNaN(parsedMinSalary)
            ? basePrefs.minSalary
            : parsedMinSalary,
        salaryCurrency: salaryCurrency.trim() || 'USD',
        maxJobAgeDays: maxJobAgeDays === '' ? null : Number(maxJobAgeDays) || 30,
        scoreThreshold: Math.max(0, Math.min(100, Number(scoreThreshold) || 75)),
        reviewThreshold: Math.min(
          Math.max(0, Math.min(100, Number(scoreThreshold) || 75)),
          Math.max(0, Math.min(100, Number(reviewThreshold) || 55)),
        ),
        borderlineBand: Math.max(0, Math.min(25, Number(borderlineBand) || 8)),
        dailyProactiveCap: Math.max(1, Math.min(24, Number(dailyProactiveCap) || 6)),
        maxYearsGap: Number(maxYearsGap) || 1,
        excludedTitleKeywords,
        employmentTypes,
        countInternshipsAsExperience: countInternshipsAsExp,
        countProjectsAsExperience: countProjectsAsExp,
        highRecallMode,
        dailyApplicationCap: Number(dailyCap) || 10,
      });
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['profile'] });
      void queryClient.invalidateQueries({ queryKey: ['preferences'] });
      void queryClient.invalidateQueries({ queryKey: ['setupStatus'] });
      pushToast({ title: 'Profile & preferences saved', variant: 'success' });
    },
    onError: (err) => {
      pushToast({
        title: 'Failed to save profile',
        description: err instanceof Error ? err.message : 'Check input values and try again.',
        variant: 'danger',
      });
    },
  });

  const addFactMutation = useMutation({
    mutationFn: () =>
      apiClient.createFact({
        kind: newFactKind,
        text: newFactText.trim(),
        structured: {},
      }),
    onSuccess: () => {
      setNewFactText('');
      void queryClient.invalidateQueries({ queryKey: ['facts'] });
      pushToast({ title: 'Verified fact added', variant: 'success' });
    },
  });

  const deleteFactMutation = useMutation({
    mutationFn: apiClient.deleteFact,
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['facts'] }),
  });

  const refreshIntelligenceMutation = useMutation({
    mutationFn: apiClient.refreshProfileIntelligence,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['profileIntelligence'] });
      pushToast({ title: 'AI candidate profile refreshed', variant: 'success' });
    },
    onError: (err) => {
      pushToast({
        title: 'Failed to refresh AI analysis',
        description: err instanceof Error ? err.message : 'Check your LLM connection.',
        variant: 'danger',
      });
    },
  });

  const decideLearnedMutation = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'accepted' | 'rejected' }) =>
      apiClient.decideLearnedProfileProposal(id, decision),
    onSuccess: (_res, vars) => {
      void queryClient.invalidateQueries({ queryKey: ['learnedProfileProposals'] });
      void queryClient.invalidateQueries({ queryKey: ['preferences'] });
      void queryClient.invalidateQueries({ queryKey: ['profile'] });
      pushToast({
        title:
          vars.decision === 'accepted'
            ? 'Applied learned suggestion to Search Profile'
            : 'Dismissed suggestion',
        variant: 'success',
      });
    },
  });

  const undoProfileMutation = useMutation({
    mutationFn: apiClient.undoSearchProfile,
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['learnedProfileProposals'] });
      void queryClient.invalidateQueries({ queryKey: ['preferences'] });
      pushToast({
        title: res.undone ? 'Reverted last Search Profile change' : 'Nothing left to undo',
        variant: 'info',
      });
    },
  });

  if (profileQuery.isLoading || factsQuery.isLoading) return <Skeleton className="h-64" />;
  if (profileQuery.isError) {
    return (
      <ErrorState
        message={profileQuery.error.message}
        onRetry={() => void profileQuery.refetch()}
      />
    );
  }

  const facts = (factsQuery.data?.facts ?? []).filter((f) =>
    filterKind === 'all' ? true : f.kind === filterKind,
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-fg">Profile & Verified Facts</h1>
          <p className="text-xs text-fg-muted">
            Configure your experience level, multiple target roles, preferred cities, and grounded
            profile facts.
          </p>
        </div>
        <Button
          loading={saveProfileMutation.isPending}
          onClick={() => saveProfileMutation.mutate()}
        >
          Save Profile & Preferences
        </Button>
      </div>

      <Card
        title="1. Candidate Identity & Experience"
        description="Your total years of experience directly calibrates JD seniority checks and relevance scoring."
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input label="Full Name" value={fullName} onChange={(e) => setFullName(e.target.value)} />
          <Input label="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Input label="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <Input
            label="Current City / Base Location"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder="e.g. Bengaluru, India"
          />
          <div className="space-y-1.5">
            <Input
              label="Years of Experience"
              type="number"
              step="0.5"
              min="0"
              max="50"
              value={yearsOfExperience}
              onChange={(e) => setYearsOfExperience(e.target.value)}
              placeholder="e.g. 0 for Fresher, 1.5, 3"
            />
            <div className="flex flex-wrap gap-1.5">
              {EXPERIENCE_PRESETS.map((preset) => (
                <button
                  key={preset.value}
                  type="button"
                  onClick={() => setYearsOfExperience(preset.value)}
                  className={`rounded-sm border px-2 py-0.5 text-[11px] transition-colors ${
                    yearsOfExperience === preset.value
                      ? 'border-accent bg-accent/15 font-medium text-fg'
                      : 'border-border bg-surface-muted/60 text-fg-muted hover:text-fg'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
          <Input
            label="Work Authorization"
            value={workAuth}
            onChange={(e) => setWorkAuth(e.target.value)}
            placeholder="e.g. Authorized in India / US citizen"
          />
          <Input
            label="GitHub URL"
            value={github}
            onChange={(e) => setGithub(e.target.value)}
            placeholder="https://github.com/username"
          />
          <Input
            label="LinkedIn URL"
            value={linkedin}
            onChange={(e) => setLinkedin(e.target.value)}
            placeholder="https://linkedin.com/in/username"
          />
        </div>
        <div className="mt-4 space-y-4 border-t border-border pt-4">
          <TagInput
            label="Excluded Title Keywords (Hard Gate)"
            values={excludedTitleKeywords}
            onChange={setExcludedTitleKeywords}
            placeholder="e.g. senior, staff, lead, support, sales..."
            suggestions={['senior', 'staff', 'principal', 'lead', 'manager', 'director', 'support']}
          />
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <span className="font-medium text-fg-muted">Allowed Employment Types:</span>
            {(['full_time', 'contract', 'internship', 'part_time'] as const).map((et) => (
              <label key={et} className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={employmentTypes.includes(et)}
                  onChange={(e) =>
                    setEmploymentTypes((prev) =>
                      e.target.checked ? [...prev, et] : prev.filter((x) => x !== et),
                    )
                  }
                  className="h-3.5 w-3.5 rounded border-border accent-accent"
                />
                <span>{et}</span>
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-6 text-xs">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={countInternshipsAsExp}
                onChange={(e) => setCountInternshipsAsExp(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-border accent-accent"
              />
              <span>Count internships toward total years of experience</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={countProjectsAsExp}
                onChange={(e) => setCountProjectsAsExp(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-border accent-accent"
              />
              <span>Count projects toward total years of experience</span>
            </label>
          </div>
        </div>
      </Card>

      <Card
        title="2. Target Roles & Career Stage"
        description="Add each role individually using the box or quick-add pills below — no comma formatting required."
      >
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <TagInput
            id="target-roles-input"
            label="Target Job Roles"
            values={targetRoles}
            onChange={setTargetRoles}
            placeholder="Add a role (e.g. Full Stack Developer) and press Enter"
            suggestions={ROLE_SUGGESTIONS}
            emptyText="No target roles added yet"
          />
          <TagInput
            id="seniority-input"
            label="Preferred Seniority Levels"
            values={seniority}
            onChange={setSeniority}
            placeholder="Add seniority level (e.g. Entry-level) and press Enter"
            suggestions={SENIORITY_SUGGESTIONS}
            emptyText="Any seniority level"
          />
        </div>
        <div className="mt-4 space-y-4 border-t border-border pt-4">
          <TagInput
            label="Excluded Title Keywords (Hard Gate)"
            values={excludedTitleKeywords}
            onChange={setExcludedTitleKeywords}
            placeholder="e.g. senior, staff, lead, support, sales..."
            suggestions={['senior', 'staff', 'principal', 'lead', 'manager', 'director', 'support']}
          />
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <span className="font-medium text-fg-muted">Allowed Employment Types:</span>
            {(['full_time', 'contract', 'internship', 'part_time'] as const).map((et) => (
              <label key={et} className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={employmentTypes.includes(et)}
                  onChange={(e) =>
                    setEmploymentTypes((prev) =>
                      e.target.checked ? [...prev, et] : prev.filter((x) => x !== et),
                    )
                  }
                  className="h-3.5 w-3.5 rounded border-border accent-accent"
                />
                <span>{et}</span>
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-6 text-xs">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={countInternshipsAsExp}
                onChange={(e) => setCountInternshipsAsExp(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-border accent-accent"
              />
              <span>Count internships toward total years of experience</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={countProjectsAsExp}
                onChange={(e) => setCountProjectsAsExp(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-border accent-accent"
              />
              <span>Count projects toward total years of experience</span>
            </label>
          </div>
        </div>
      </Card>

      <Card
        title="3. Work Mode & Multiple Cities / Locations"
        description="Add as many preferred cities or countries as you are open to working in."
      >
        <div className="space-y-4">
          <div className="max-w-xs space-y-1">
            <label htmlFor="remote-pref" className="block text-xs font-medium text-fg">
              Work Mode Preference
            </label>
            <select
              id="remote-pref"
              value={remotePreference}
              onChange={(e) =>
                setRemotePreference(e.target.value as ProfilePreferences['remotePreference'])
              }
              className="h-9 w-full rounded-sm border border-border bg-surface px-3 text-sm text-fg"
            >
              <option value="any">Any (Remote, Hybrid & Onsite)</option>
              <option value="remote_only">Remote Only</option>
              <option value="hybrid">Hybrid</option>
              <option value="onsite">Onsite</option>
            </select>
          </div>

          <TagInput
            id="preferred-cities-input"
            label="Preferred Cities & Locations"
            values={locations}
            onChange={setLocations}
            placeholder="Type a city (e.g. Bengaluru, Pune, Remote) and press Enter"
            suggestions={CITY_SUGGESTIONS}
            emptyText="Open to all locations"
          />
        </div>
        <div className="mt-4 space-y-4 border-t border-border pt-4">
          <TagInput
            label="Excluded Title Keywords (Hard Gate)"
            values={excludedTitleKeywords}
            onChange={setExcludedTitleKeywords}
            placeholder="e.g. senior, staff, lead, support, sales..."
            suggestions={['senior', 'staff', 'principal', 'lead', 'manager', 'director', 'support']}
          />
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <span className="font-medium text-fg-muted">Allowed Employment Types:</span>
            {(['full_time', 'contract', 'internship', 'part_time'] as const).map((et) => (
              <label key={et} className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={employmentTypes.includes(et)}
                  onChange={(e) =>
                    setEmploymentTypes((prev) =>
                      e.target.checked ? [...prev, et] : prev.filter((x) => x !== et),
                    )
                  }
                  className="h-3.5 w-3.5 rounded border-border accent-accent"
                />
                <span>{et}</span>
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-6 text-xs">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={countInternshipsAsExp}
                onChange={(e) => setCountInternshipsAsExp(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-border accent-accent"
              />
              <span>Count internships toward total years of experience</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={countProjectsAsExp}
                onChange={(e) => setCountProjectsAsExp(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-border accent-accent"
              />
              <span>Count projects toward total years of experience</span>
            </label>
          </div>
        </div>
      </Card>

      <Card
        title="4. Matching Rules, Compensation & Blocklists"
        description="Control minimum relevance score, salary expectations, deal-breakers, and companies to never apply to."
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <Input
            label="Apply Threshold (0-100)"
            type="number"
            min="0"
            max="100"
            value={scoreThreshold}
            onChange={(e) => setScoreThreshold(e.target.value)}
          />
          <Input
            label="Review Threshold (0-100)"
            type="number"
            min="0"
            max="100"
            value={reviewThreshold}
            onChange={(e) => setReviewThreshold(e.target.value)}
          />
          <Input
            label="Borderline Band (+/-)"
            type="number"
            min="0"
            max="25"
            value={borderlineBand}
            onChange={(e) => setBorderlineBand(e.target.value)}
          />
          <Input
            label="Daily iMessage Digest Cap"
            type="number"
            min="1"
            max="24"
            value={dailyProactiveCap}
            onChange={(e) => setDailyProactiveCap(e.target.value)}
          />
          <Input
            label="Max Years Gap Tolerance"
            type="number"
            min="0"
            max="10"
            step="0.5"
            value={maxYearsGap}
            onChange={(e) => setMaxYearsGap(e.target.value)}
          />
          <Input
            label="Daily Application Cap"
            type="number"
            min="1"
            max="100"
            value={dailyCap}
            onChange={(e) => setDailyCap(e.target.value)}
          />
          <div className="space-y-1">
            <label htmlFor="max-job-age" className="block text-xs font-medium text-fg">
              Fresh Jobs Limit (Max Age)
            </label>
            <select
              id="max-job-age"
              value={maxJobAgeDays}
              onChange={(e) => setMaxJobAgeDays(e.target.value)}
              className="h-9 w-full rounded-sm border border-border bg-surface px-3 text-sm text-fg"
            >
              <option value="1">Last 24 hours (1 day)</option>
              <option value="3">Last 3 days</option>
              <option value="7">Last 7 days</option>
              <option value="14">Last 14 days</option>
              <option value="30">Last 30 days (Default)</option>
              <option value="60">Last 60 days (2 months)</option>
              <option value="90">Last 90 days (3 months)</option>
              <option value="180">Last 6 months</option>
              <option value="">Any age</option>
            </select>
          </div>
          <Input
            label="Minimum Annual Salary"
            type="number"
            min="0"
            value={minSalary}
            onChange={(e) => setMinSalary(e.target.value)}
            placeholder="Optional"
          />
          <div className="space-y-1">
            <label htmlFor="salary-currency" className="block text-xs font-medium text-fg">
              Salary Currency
            </label>
            <select
              id="salary-currency"
              value={salaryCurrency}
              onChange={(e) => setSalaryCurrency(e.target.value)}
              className="h-9 w-full rounded-sm border border-border bg-surface px-3 text-sm text-fg"
            >
              <option value="INR">INR</option>
              <option value="USD">USD</option>
              <option value="EUR">EUR</option>
              <option value="GBP">GBP</option>
            </select>
          </div>
        </div>

        <div className="mt-5 grid grid-cols-1 gap-5 lg:grid-cols-2">
          <TagInput
            id="deal-breakers-input"
            label="Deal-breakers"
            values={dealBreakers}
            onChange={setDealBreakers}
            placeholder="Add a deal-breaker and press Enter"
            suggestions={DEAL_BREAKER_SUGGESTIONS}
            emptyText="No deal-breakers configured"
          />
          <TagInput
            id="blocked-companies-input"
            label="Blocked Companies"
            values={blockedCompanies}
            onChange={setBlockedCompanies}
            placeholder="Add company name to exclude permanently"
            emptyText="No blocked companies"
            hint='Companies blocked via AI chat ("Don&apos;t apply to this company again") also appear here.'
          />
        </div>

        <div className="mt-4">
          <Button
            loading={saveProfileMutation.isPending}
            onClick={() => saveProfileMutation.mutate()}
          >
            Save Profile & Preferences
          </Button>
        </div>
        <div className="mt-4 space-y-4 border-t border-border pt-4">
          <TagInput
            label="Excluded Title Keywords (Hard Gate)"
            values={excludedTitleKeywords}
            onChange={setExcludedTitleKeywords}
            placeholder="e.g. senior, staff, lead, support, sales..."
            suggestions={['senior', 'staff', 'principal', 'lead', 'manager', 'director', 'support']}
          />
          <div className="flex flex-wrap items-center gap-4 text-xs">
            <span className="font-medium text-fg-muted">Allowed Employment Types:</span>
            {(['full_time', 'contract', 'internship', 'part_time'] as const).map((et) => (
              <label key={et} className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={employmentTypes.includes(et)}
                  onChange={(e) =>
                    setEmploymentTypes((prev) =>
                      e.target.checked ? [...prev, et] : prev.filter((x) => x !== et),
                    )
                  }
                  className="h-3.5 w-3.5 rounded border-border accent-accent"
                />
                <span>{et}</span>
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-6 text-xs">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={countInternshipsAsExp}
                onChange={(e) => setCountInternshipsAsExp(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-border accent-accent"
              />
              <span>Count internships toward total years of experience</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={countProjectsAsExp}
                onChange={(e) => setCountProjectsAsExp(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-border accent-accent"
              />
              <span>Count projects toward total years of experience</span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={highRecallMode}
                onChange={(e) => setHighRecallMode(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-border accent-accent"
              />
              <span>
                High-Recall Discovery Mode (admit adjacent roles, transferable skills & project
                capabilities)
              </span>
            </label>
          </div>
        </div>
      </Card>

      {intelligenceQuery.data?.insight && (
        <Card
          title="AI Candidate Profile Intelligence & Role Expansion"
          description="Demonstrated capabilities weighted over listed skills, dynamic semantic skill links, and expanded job titles discovered from your CV."
          actions={
            <Button
              size="sm"
              variant="secondary"
              loading={refreshIntelligenceMutation.isPending}
              onClick={() => refreshIntelligenceMutation.mutate()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh AI Analysis
            </Button>
          }
        >
          {(() => {
            const insight = intelligenceQuery.data.insight;
            return (
              <div className="space-y-4 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <Sparkles className="h-4 w-4 text-accent" />
                  <span className="font-medium text-fg">
                    Suitable Seniorities:{' '}
                    {insight.suitableSeniorities.length > 0
                      ? insight.suitableSeniorities.join(', ')
                      : 'Flexible'}
                  </span>
                  {insight.capabilitySummary && (
                    <span className="text-fg-muted">— {insight.capabilitySummary}</span>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  <div>
                    <p className="mb-1.5 font-semibold uppercase tracking-wide text-fg-muted">
                      Demonstrated Skills (Projects & Work)
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {insight.demonstratedSkills.length > 0 ? (
                        insight.demonstratedSkills.slice(0, 18).map((s) => (
                          <Badge key={s} variant="success">
                            {s}
                          </Badge>
                        ))
                      ) : (
                        <span className="text-fg-muted">Upload a CV or add project facts.</span>
                      )}
                    </div>
                  </div>
                  <div>
                    <p className="mb-1.5 font-semibold uppercase tracking-wide text-fg-muted">
                      Listed / Additional Skills
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {insight.listedOnlySkills.length > 0 ? (
                        insight.listedOnlySkills.slice(0, 18).map((s) => (
                          <Badge key={s} variant="neutral">
                            {s}
                          </Badge>
                        ))
                      ) : (
                        <span className="text-fg-muted">
                          None extra beyond demonstrated skills.
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                  <div>
                    <p className="mb-1.5 font-semibold uppercase tracking-wide text-fg-muted">
                      Direct Roles
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {insight.expandedRoles.direct.map((r) => (
                        <Badge key={r} variant="info">
                          {r}
                        </Badge>
                      ))}
                    </div>
                  </div>
                  <div>
                    <p className="mb-1.5 font-semibold uppercase tracking-wide text-fg-muted">
                      Adjacent Roles
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {insight.expandedRoles.adjacent.map((r) => (
                        <Badge key={r} variant="warning">
                          {r}
                        </Badge>
                      ))}
                    </div>
                  </div>
                  <div>
                    <p className="mb-1.5 font-semibold uppercase tracking-wide text-fg-muted">
                      Emerging & Hybrid Roles
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {insight.expandedRoles.emergingHybrid.map((r) => (
                        <Badge key={r} variant="neutral">
                          {r}
                        </Badge>
                      ))}
                    </div>
                  </div>
                </div>

                {insight.skillRelationships.length > 0 && (
                  <div>
                    <p className="mb-1.5 font-semibold uppercase tracking-wide text-fg-muted">
                      Semantic & Transferable Skill Graph
                    </p>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {insight.skillRelationships.slice(0, 8).map((rel) => (
                        <div
                          key={rel.skill}
                          className="rounded-sm border border-border bg-surface-muted/30 p-2"
                        >
                          <span className="font-semibold text-fg">{rel.skill}</span>
                          {rel.equivalents.length > 0 && (
                            <span className="text-fg-muted">
                              {' '}
                              → {rel.equivalents.slice(0, 4).join(', ')}
                            </span>
                          )}
                          {rel.transferableCapabilities.length > 0 && (
                            <p className="text-[11px] text-fg-muted">
                              Transferable: {rel.transferableCapabilities.slice(0, 3).join(', ')}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
        </Card>
      )}

      <Card
        title="What I've Learned & Pending Suggestions"
        description="Suggestions learned from your chat feedback and skip patterns. Nothing updates your Search Profile silently without your approval."
        actions={
          (learnedQuery.data?.undoAvailable ?? 0) > 0 ? (
            <Button
              size="sm"
              variant="secondary"
              loading={undoProfileMutation.isPending}
              onClick={() => undoProfileMutation.mutate()}
            >
              Undo Last Change ({learnedQuery.data?.undoAvailable ?? 0})
            </Button>
          ) : undefined
        }
      >
        {(learnedQuery.data?.proposals ?? []).length === 0 ? (
          <p className="text-xs text-fg-muted">
            No learned profile suggestions yet. When you skip jobs with a reason or give feedback
            in iMessage, proposed refinements will appear here for one-click approval.
          </p>
        ) : (
          <div className="space-y-2 text-xs">
            {(learnedQuery.data?.proposals ?? []).map((p) => (
              <div
                key={p.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-border bg-surface-muted/30 px-3 py-2"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-fg">
                      {p.field} ({p.action}: {String(p.proposedValue)})
                    </span>
                    <Badge
                      variant={
                        p.status === 'accepted'
                          ? 'success'
                          : p.status === 'rejected'
                            ? 'neutral'
                            : 'warning'
                      }
                    >
                      {p.status}
                    </Badge>
                  </div>
                  <p className="text-fg-muted">
                    {p.reason} • Source: {p.source}
                  </p>
                </div>
                {p.status === 'proposed' && (
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      loading={decideLearnedMutation.isPending}
                      onClick={() =>
                        decideLearnedMutation.mutate({ id: p.id, decision: 'accepted' })
                      }
                    >
                      Accept
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={decideLearnedMutation.isPending}
                      onClick={() =>
                        decideLearnedMutation.mutate({ id: p.id, decision: 'rejected' })
                      }
                    >
                      Dismiss
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card
        title="Verified Facts Store (RAG Grounding Source)"
        description="Tailored resumes and cover letters may only cite facts listed here. Editing a fact marks previously generated documents stale."
      >
        <div className="mb-4 flex flex-col gap-3 rounded-sm border border-border bg-surface-muted/40 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="New fact kind"
              value={newFactKind}
              onChange={(e) => setNewFactKind(e.target.value as FactKind)}
              className="h-9 rounded-sm border border-border bg-surface px-3 text-sm text-fg"
            >
              {FACT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              disabled={!newFactText.trim()}
              loading={addFactMutation.isPending}
              onClick={() => addFactMutation.mutate()}
            >
              <Plus className="h-3.5 w-3.5" />
              Add Verified Fact
            </Button>
          </div>
          <Textarea
            rows={2}
            placeholder="e.g. Reduced LLM inference p95 latency by 42% using vLLM tensor parallelism at Acme Corp (2024)."
            value={newFactText}
            onChange={(e) => setNewFactText(e.target.value)}
          />
        </div>

        <div className="mb-3 flex flex-wrap gap-1.5">
          <Button
            size="sm"
            variant={filterKind === 'all' ? 'primary' : 'secondary'}
            onClick={() => setFilterKind('all')}
          >
            All ({factsQuery.data?.facts.length ?? 0})
          </Button>
          {FACT_KINDS.map((k) => (
            <Button
              key={k}
              size="sm"
              variant={filterKind === k ? 'primary' : 'secondary'}
              onClick={() => setFilterKind(k)}
            >
              {k}
            </Button>
          ))}
        </div>

        {facts.length === 0 ? (
          <EmptyState
            title="No facts in this category"
            description="Upload a resume or add verified experience, project, or skill facts above."
          />
        ) : (
          <div className="space-y-2">
            {facts.map((f) => (
              <div
                key={f.id}
                className="flex items-start justify-between gap-3 rounded-sm border border-border p-3 text-sm"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Badge variant="info">{f.kind}</Badge>
                    <span className="font-mono text-[11px] text-fg-muted">{f.id.slice(0, 8)}</span>
                  </div>
                  <p className="text-fg">{f.text}</p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label="Delete fact"
                  onClick={() => deleteFactMutation.mutate(f.id)}
                >
                  <Trash2 className="h-4 w-4 text-danger" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
