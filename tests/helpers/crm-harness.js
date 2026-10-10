/**
 * GoHighLevel Core CRM & Pipeline Management - Test Execution Harness
 * Simulates Base44 entity store, pipeline Kanban state engine, and dashboard aggregations.
 */

export const DEFAULT_PIPELINE_STAGES = [
  { name: "New Lead", order: 0, color: "#7c3aed" },
  { name: "Qualified", order: 1, color: "#3b82f6" },
  { name: "Proposal", order: 2, color: "#f59e0b" },
  { name: "Negotiation", order: 3, color: "#10b981" },
  { name: "Closed Won", order: 4, color: "#ef4444" }
];

export class CrmTestHarness {
  constructor() {
    this.reset();
  }

  reset() {
    this.contacts = new Map();
    this.deals = new Map();
    this.pipelines = new Map();
    this.customFields = new Map();
    this.subAccounts = new Map();
    this.activities = new Map();
    this.idCounter = 1;
  }

  generateId(prefix = "rec") {
    return `${prefix}_${this.idCounter++}_${Date.now().toString(36)}`;
  }

  // ==========================================
  // CONTACT CRUD & OPERATIONS
  // ==========================================
  async createContact(data) {
    if (!data.first_name || typeof data.first_name !== 'string' || !data.first_name.trim()) {
      throw new Error("Validation Error: 'first_name' is required");
    }
    if (!data.last_name || typeof data.last_name !== 'string' || !data.last_name.trim()) {
      throw new Error("Validation Error: 'last_name' is required");
    }

    const validStatuses = ["lead", "prospect", "customer", "churned", "unqualified"];
    const status = data.status || "lead";
    if (!validStatuses.includes(status)) {
      throw new Error(`Validation Error: Invalid status '${status}'`);
    }

    const id = data.id || this.generateId("con");
    const now = new Date().toISOString();
    
    // Deduplicate and trim tags
    let tags = [];
    if (Array.isArray(data.tags)) {
      tags = [...new Set(data.tags.map(t => String(t).trim()).filter(Boolean))];
    }

    const contact = {
      id,
      first_name: data.first_name.trim(),
      last_name: data.last_name.trim(),
      email: data.email ? String(data.email).trim() : "",
      phone: data.phone ? String(data.phone).trim() : "",
      company: data.company ? String(data.company).trim() : "",
      job_title: data.job_title ? String(data.job_title).trim() : "",
      status,
      source: data.source || "website",
      tags,
      sub_account_id: data.sub_account_id || null,
      custom_fields: data.custom_fields || {},
      created_date: data.created_date || now,
      updated_date: now
    };

    this.contacts.set(id, contact);
    return { ...contact };
  }

  async getContact(id) {
    const c = this.contacts.get(id);
    return c ? { ...c } : null;
  }

  async updateContact(id, updates) {
    const existing = this.contacts.get(id);
    if (!existing) {
      throw new Error(`Contact not found: ${id}`);
    }

    let tags = existing.tags;
    if (updates.tags !== undefined) {
      tags = Array.isArray(updates.tags)
        ? [...new Set(updates.tags.map(t => String(t).trim()).filter(Boolean))]
        : [];
    }

    const updated = {
      ...existing,
      ...updates,
      tags,
      updated_date: new Date().toISOString()
    };

    this.contacts.set(id, updated);
    return { ...updated };
  }

  async deleteContact(id) {
    const existed = this.contacts.delete(id);
    return existed;
  }

  async listContacts({ sub_account_id, search, status, tag, limit = 500, offset = 0 } = {}) {
    let list = Array.from(this.contacts.values());

    if (sub_account_id) {
      list = list.filter(c => c.sub_account_id === sub_account_id);
    }

    if (status && status !== "all") {
      list = list.filter(c => c.status === status);
    }

    if (tag) {
      list = list.filter(c => c.tags && c.tags.includes(tag));
    }

    if (search && typeof search === 'string' && search.trim() !== '') {
      const q = search.trim().toLowerCase();
      list = list.filter(c => {
        const full = `${c.first_name} ${c.last_name} ${c.email} ${c.company}`.toLowerCase();
        return full.includes(q);
      });
    }

    // Sort descending by created_date
    list.sort((a, b) => new Date(b.created_date) - new Date(a.created_date));

    return list.slice(offset, offset + limit).map(c => ({ ...c }));
  }

  async bulkAddTag(contactIds, tagToAdd) {
    const cleanTag = String(tagToAdd || "").trim();
    if (!cleanTag) return 0;

    let updatedCount = 0;
    for (const id of contactIds) {
      const contact = this.contacts.get(id);
      if (contact) {
        const newTags = [...new Set([...(contact.tags || []), cleanTag])];
        this.contacts.set(id, { ...contact, tags: newTags, updated_date: new Date().toISOString() });
        updatedCount++;
      }
    }
    return updatedCount;
  }

  async bulkDeleteContacts(contactIds) {
    let deletedCount = 0;
    for (const id of contactIds) {
      if (this.contacts.delete(id)) {
        deletedCount++;
      }
    }
    return deletedCount;
  }

  // ==========================================
  // OPPORTUNITY (DEAL) CRUD & KANBAN
  // ==========================================
  async createDeal(data) {
    if (!data.title || typeof data.title !== 'string' || !data.title.trim()) {
      throw new Error("Validation Error: 'title' is required");
    }
    if (!data.stage || typeof data.stage !== 'string' || !data.stage.trim()) {
      throw new Error("Validation Error: 'stage' is required");
    }

    const id = data.id || this.generateId("deal");
    const now = new Date().toISOString();

    let rawValue = data.value;
    let numericValue = Number(rawValue);
    if (isNaN(numericValue) || numericValue < 0) {
      numericValue = 0;
    }

    let probability = data.probability !== undefined ? Number(data.probability) : 50;
    if (isNaN(probability)) probability = 50;
    probability = Math.max(0, Math.min(100, probability));

    const validStatuses = ["open", "won", "lost", "abandoned"];
    let status = data.status || "open";
    if (!validStatuses.includes(status)) {
      status = "open";
    }

    // Auto-set status won if stage is Closed Won
    if (data.stage === "Closed Won" || data.stage === "Won") {
      status = "won";
      probability = 100;
    }

    const deal = {
      id,
      title: data.title.trim(),
      contact_id: data.contact_id || null,
      contact_name: data.contact_name || "",
      pipeline_id: data.pipeline_id || null,
      stage: data.stage.trim(),
      stage_order: data.stage_order || 0,
      value: numericValue,
      currency: data.currency || "USD",
      probability,
      status,
      close_date: data.close_date || "",
      sub_account_id: data.sub_account_id || null,
      notes: data.notes || "",
      tags: Array.isArray(data.tags) ? [...data.tags] : [],
      created_date: data.created_date || now,
      updated_date: now
    };

    this.deals.set(id, deal);
    return { ...deal };
  }

  async getDeal(id) {
    const d = this.deals.get(id);
    return d ? { ...d } : null;
  }

  async updateDeal(id, updates) {
    const existing = this.deals.get(id);
    if (!existing) {
      throw new Error(`Deal not found: ${id}`);
    }

    let value = existing.value;
    if (updates.value !== undefined) {
      const num = Number(updates.value);
      value = isNaN(num) || num < 0 ? 0 : num;
    }

    let probability = existing.probability;
    if (updates.probability !== undefined) {
      const num = Number(updates.probability);
      probability = isNaN(num) ? 50 : Math.max(0, Math.min(100, num));
    }

    let stage = updates.stage !== undefined ? String(updates.stage).trim() : existing.stage;
    let status = updates.status !== undefined ? updates.status : existing.status;

    if (stage === "Closed Won" || stage === "Won") {
      status = "won";
      probability = 100;
    }

    const updated = {
      ...existing,
      ...updates,
      value,
      probability,
      stage,
      status,
      updated_date: new Date().toISOString()
    };

    this.deals.set(id, updated);
    return { ...updated };
  }

  async deleteDeal(id) {
    return this.deals.delete(id);
  }

  async listDeals({ sub_account_id, pipeline_id, stage, status } = {}) {
    let list = Array.from(this.deals.values());

    if (sub_account_id) {
      list = list.filter(d => d.sub_account_id === sub_account_id);
    }
    if (pipeline_id) {
      list = list.filter(d => d.pipeline_id === pipeline_id);
    }
    if (stage) {
      list = list.filter(d => d.stage === stage);
    }
    if (status && status !== "all") {
      list = list.filter(d => d.status === status);
    }

    list.sort((a, b) => new Date(b.created_date) - new Date(a.created_date));
    return list.map(d => ({ ...d }));
  }

  // ==========================================
  // PIPELINES & STAGE CONFIGURATION
  // ==========================================
  async createPipeline(data) {
    const id = data.id || this.generateId("pipe");
    const stages = (data.stages && data.stages.length > 0)
      ? data.stages.map((s, i) => ({
          id: s.id || `stage_${i}`,
          name: typeof s === 'string' ? s : s.name,
          order: s.order !== undefined ? s.order : i,
          color: s.color || "#3b82f6"
        }))
      : DEFAULT_PIPELINE_STAGES.map((s, i) => ({ ...s, id: `stage_${i}` }));

    const pipeline = {
      id,
      name: data.name || "Sales Pipeline",
      stages,
      sub_account_id: data.sub_account_id || null,
      is_default: data.is_default || false,
      created_date: new Date().toISOString()
    };

    this.pipelines.set(id, pipeline);
    return { ...pipeline };
  }

  async getPipeline(id) {
    const p = this.pipelines.get(id);
    return p ? { ...p } : null;
  }

  // ==========================================
  // DRAG-AND-DROP MECHANICS & AGGREGATIONS
  // ==========================================
  async handleDropDeal({ dealId, targetStage, targetStatusOverride }) {
    const deal = this.deals.get(dealId);
    if (!deal) {
      throw new Error(`Cannot drag non-existent deal: ${dealId}`);
    }

    // Dropping on the same stage without status override is a no-op
    if (deal.stage === targetStage && !targetStatusOverride) {
      return { ...deal, noop: true };
    }

    let nextStatus = targetStatusOverride || deal.status;
    let probability = deal.probability;

    if (targetStage === "Closed Won" || targetStage === "Won" || targetStatusOverride === "won") {
      nextStatus = "won";
      probability = 100;
    } else if (targetStatusOverride === "lost") {
      nextStatus = "lost";
      probability = 0;
    } else if (targetStatusOverride === "abandoned") {
      nextStatus = "abandoned";
    }

    const updated = await this.updateDeal(dealId, {
      stage: targetStage || deal.stage,
      status: nextStatus,
      probability
    });

    return updated;
  }

  getStageAggregation(pipelineId, stageName, subAccountId = null) {
    let deals = Array.from(this.deals.values()).filter(d => d.stage === stageName);
    if (pipelineId) {
      deals = deals.filter(d => !d.pipeline_id || d.pipeline_id === pipelineId);
    }
    if (subAccountId) {
      deals = deals.filter(d => d.sub_account_id === subAccountId);
    }

    const count = deals.length;
    const totalValue = deals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);

    return {
      stage: stageName,
      count,
      totalValue,
      deals: deals.map(d => ({ ...d }))
    };
  }

  // ==========================================
  // DASHBOARD & CRM METRICS CALCULATIONS
  // ==========================================
  getDashboardMetrics(subAccountId = null) {
    let contacts = Array.from(this.contacts.values());
    let deals = Array.from(this.deals.values());

    if (subAccountId) {
      contacts = contacts.filter(c => c.sub_account_id === subAccountId);
      deals = deals.filter(d => d.sub_account_id === subAccountId);
    }

    const totalContacts = contacts.length;
    const openDeals = deals.filter(d => d.status === "open");
    const wonDeals = deals.filter(d => d.status === "won");
    const lostDeals = deals.filter(d => d.status === "lost");

    const totalOpenPipelineValue = openDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
    const revenueWon = wonDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);

    const winRate = deals.length > 0
      ? Math.round((wonDeals.length / deals.length) * 100)
      : 0;

    const contactStatusCounts = {
      lead: contacts.filter(c => c.status === "lead").length,
      prospect: contacts.filter(c => c.status === "prospect").length,
      customer: contacts.filter(c => c.status === "customer").length,
      churned: contacts.filter(c => c.status === "churned").length,
      unqualified: contacts.filter(c => c.status === "unqualified").length
    };

    return {
      totalContacts,
      totalOpenPipelineValue,
      revenueWon,
      openDealsCount: openDeals.length,
      wonDealsCount: wonDeals.length,
      lostDealsCount: lostDeals.length,
      winRatePercentage: winRate,
      winRateFormatted: `${winRate}%`,
      contactStatusCounts
    };
  }

  // ==========================================
  // CSV EXPORT / IMPORT SIMULATION
  // ==========================================
  exportContactsCsv(subAccountId = null) {
    let contacts = Array.from(this.contacts.values());
    if (subAccountId) {
      contacts = contacts.filter(c => c.sub_account_id === subAccountId);
    }

    const headers = ["first_name", "last_name", "email", "phone", "company", "status"];
    const rows = contacts.map(c => 
      headers.map(h => `"${(c[h] || "").replace(/"/g, '""')}"`).join(",")
    );

    return [headers.join(","), ...rows].join("\n");
  }

  async importContactsCsv(csvText, subAccountId = null) {
    if (!csvText || typeof csvText !== 'string') return 0;
    const lines = csvText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length < 2) return 0;

    const headers = lines[0].split(',').map(h => h.replace(/^"|"$/g, '').trim());
    let imported = 0;

    for (let i = 1; i < lines.length; i++) {
      const rawValues = lines[i].split(',').map(v => v.replace(/^"|"$/g, '').trim());
      const record = {};
      headers.forEach((h, idx) => {
        if (rawValues[idx] !== undefined) record[h] = rawValues[idx];
      });

      if (record.first_name && record.last_name) {
        await this.createContact({
          ...record,
          sub_account_id: subAccountId
        });
        imported++;
      }
    }

    return imported;
  }
}
