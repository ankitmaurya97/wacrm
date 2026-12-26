"use client";

import { useCallback, useEffect, useState } from "react";
import { Building2, Edit2, ExternalLink, Loader2, MapPin, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { Project } from "@/types";

interface ProjectFormState {
  name: string;
  location_name: string;
  price_range: string;
  configurations: string;
  rera_id: string;
  brochure_url: string;
  floor_plan_url: string;
  meta_ad_ids: string;
  template_names: string;
  is_active: boolean;
}

const EMPTY_FORM: ProjectFormState = {
  name: "",
  location_name: "",
  price_range: "",
  configurations: "",
  rera_id: "",
  brochure_url: "",
  floor_plan_url: "",
  meta_ad_ids: "",
  template_names: "",
  is_active: true,
};

function toForm(p: Project): ProjectFormState {
  return {
    name: p.name,
    location_name: p.location_name ?? "",
    price_range: p.price_range ?? "",
    configurations: p.configurations ?? "",
    rera_id: p.rera_id ?? "",
    brochure_url: p.brochure_url ?? "",
    floor_plan_url: p.floor_plan_url ?? "",
    meta_ad_ids: (p.meta_ad_ids ?? []).join(", "),
    template_names: (p.template_names ?? []).join(", "),
    is_active: p.is_active,
  };
}

function splitCsv(value: string): string[] {
  return value
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

export default function ProjectsPage() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Project | null>(null);
  const [form, setForm] = useState<ProjectFormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);

  const loadProjects = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/projects");
      if (!res.ok) throw new Error("Failed to load projects");
      const data = await res.json();
      setProjects(data.projects ?? []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load projects");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  const openCreate = () => {
    setEditing(null);
    setForm(EMPTY_FORM);
    setDialogOpen(true);
  };

  const openEdit = (p: Project) => {
    setEditing(p);
    setForm(toForm(p));
    setDialogOpen(true);
  };

  const handleSave = async () => {
    if (!form.name.trim()) {
      toast.error("Project name is required");
      return;
    }
    setSaving(true);
    try {
      const payload = {
        name: form.name.trim(),
        location_name: form.location_name.trim() || null,
        price_range: form.price_range.trim() || null,
        configurations: form.configurations.trim() || null,
        rera_id: form.rera_id.trim() || null,
        brochure_url: form.brochure_url.trim() || null,
        floor_plan_url: form.floor_plan_url.trim() || null,
        meta_ad_ids: splitCsv(form.meta_ad_ids),
        template_names: splitCsv(form.template_names),
        is_active: form.is_active,
      };
      const res = await fetch(
        editing ? `/api/projects/${editing.id}` : "/api/projects",
        {
          method: editing ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Failed to save project");
      toast.success(editing ? "Project updated" : "Project created");
      setDialogOpen(false);
      await loadProjects();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save project");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (p: Project) => {
    if (!window.confirm(`Delete project "${p.name}"?`)) return;
    try {
      const res = await fetch(`/api/projects/${p.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to delete project");
      toast.success("Project deleted");
      await loadProjects();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to delete project");
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-foreground">
            <Building2 className="h-6 w-6 text-primary" />
            Projects Catalog
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Manage marketed real estate projects, brochures, Meta Ad IDs, and templates for multi-project Flows.
          </p>
        </div>
        <Button onClick={openCreate}>
          <Plus className="mr-1.5 h-4 w-4" />
          Add Project
        </Button>
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-16 text-muted-foreground">
          <Loader2 className="mr-2 h-5 w-5 animate-spin" />
          Loading projects...
        </div>
      ) : projects.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-card/50 p-12 text-center">
          <Building2 className="mx-auto h-10 w-10 text-muted-foreground/60" />
          <h2 className="mt-3 text-base font-semibold text-foreground">No projects yet</h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            Add your properties here so Flows can reference{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">{"{{vars.project_name}}"}</code>{" "}
            and{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">{"{{vars.project_brochure_url}}"}</code>{" "}
            automatically.
          </p>
          <Button className="mt-4" onClick={openCreate}>
            <Plus className="mr-1.5 h-4 w-4" />
            Create First Project
          </Button>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {projects.map((p) => (
            <div
              key={p.id}
              className="flex flex-col justify-between rounded-xl border border-border bg-card p-5 shadow-sm"
            >
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-semibold text-foreground">{p.name}</h3>
                    {p.location_name && (
                      <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                        <MapPin className="h-3.5 w-3.5" />
                        {p.location_name}
                      </p>
                    )}
                  </div>
                  <Badge variant={p.is_active ? "default" : "secondary"}>
                    {p.is_active ? "Active" : "Inactive"}
                  </Badge>
                </div>

                <div className="space-y-1 text-xs text-muted-foreground">
                  {p.configurations && <div>Config: {p.configurations}</div>}
                  {p.price_range && <div>Price: {p.price_range}</div>}
                  {p.rera_id && <div>RERA: {p.rera_id}</div>}
                </div>

                <div className="flex flex-wrap gap-1.5 pt-1">
                  {p.brochure_url && (
                    <a
                      href={p.brochure_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded bg-muted px-2 py-0.5 text-xs text-foreground hover:underline"
                    >
                      Brochure <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  {p.meta_ad_ids.length > 0 && (
                    <Badge variant="outline" className="text-[11px]">
                      {p.meta_ad_ids.length} Ad ID{p.meta_ad_ids.length === 1 ? "" : "s"}
                    </Badge>
                  )}
                  {p.template_names.length > 0 && (
                    <Badge variant="outline" className="text-[11px]">
                      {p.template_names.length} Template{p.template_names.length === 1 ? "" : "s"}
                    </Badge>
                  )}
                </div>
              </div>

              <div className="mt-4 flex items-center justify-end gap-2 border-t border-border pt-3">
                <Button variant="ghost" size="sm" onClick={() => openEdit(p)}>
                  <Edit2 className="mr-1 h-3.5 w-3.5" />
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-red-400 hover:bg-red-500/10 hover:text-red-300"
                  onClick={() => void handleDelete(p)}
                >
                  <Trash2 className="mr-1 h-3.5 w-3.5" />
                  Delete
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit Project" : "New Project"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 pt-2">
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">Project Name *</label>
              <Input
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="Skyline Towers"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">Location</label>
                <Input
                  value={form.location_name}
                  onChange={(e) => setForm((f) => ({ ...f, location_name: e.target.value }))}
                  placeholder="Sector 65, Gurugram"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">Price Range</label>
                <Input
                  value={form.price_range}
                  onChange={(e) => setForm((f) => ({ ...f, price_range: e.target.value }))}
                  placeholder="₹2.4 Cr – ₹4.1 Cr"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">Configurations</label>
                <Input
                  value={form.configurations}
                  onChange={(e) => setForm((f) => ({ ...f, configurations: e.target.value }))}
                  placeholder="3 BHK, 4 BHK, Penthouse"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-muted-foreground">RERA ID</label>
                <Input
                  value={form.rera_id}
                  onChange={(e) => setForm((f) => ({ ...f, rera_id: e.target.value }))}
                  placeholder="RC/REP/HARERA/GGM/..."
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">Brochure PDF URL</label>
              <Input
                value={form.brochure_url}
                onChange={(e) => setForm((f) => ({ ...f, brochure_url: e.target.value }))}
                placeholder="https://.../skyline-brochure.pdf"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">Floor Plan URL</label>
              <Input
                value={form.floor_plan_url}
                onChange={(e) => setForm((f) => ({ ...f, floor_plan_url: e.target.value }))}
                placeholder="https://.../skyline-floorplan.pdf"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">
                Meta Ad IDs (comma-separated)
              </label>
              <Input
                value={form.meta_ad_ids}
                onChange={(e) => setForm((f) => ({ ...f, meta_ad_ids: e.target.value }))}
                placeholder="120210000123456789"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">
                Linked Template Names (comma-separated)
              </label>
              <Input
                value={form.template_names}
                onChange={(e) => setForm((f) => ({ ...f, template_names: e.target.value }))}
                placeholder="skyline_launch_brochure"
              />
            </div>
            <label className="flex items-center gap-2 pt-1 text-xs text-foreground">
              <input
                type="checkbox"
                checked={form.is_active}
                onChange={(e) => setForm((f) => ({ ...f, is_active: e.target.checked }))}
              />
              Project is active
            </label>
            <div className="flex justify-end gap-2 pt-3">
              <Button variant="outline" onClick={() => setDialogOpen(false)}>
                Cancel
              </Button>
              <Button onClick={() => void handleSave()} disabled={saving}>
                {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                {editing ? "Save Changes" : "Create Project"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
