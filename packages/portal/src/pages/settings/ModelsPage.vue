<script setup lang="ts">
/**
 * Settings > Models (llm-providers): text-model providers (OpenAI-compatible servers next to the built-in Gemini),
 * the models on them, and which model each role and module tier uses.
 */
import { computed, onMounted, ref } from "vue";
import { Badge, Button, Card, DataTable, Drawer, Input, PageLayout, type Column } from "@friday/portal-ui";
import { api } from "../../composables/useApi.js";
import {
  assignmentsBody, assignmentsDraft, blankModel, blankProvider, canSaveModel, canSaveProvider, defaultLabel, modelBody, modelDraft, providerBody, providerDraft,
  ROLE_LABELS, ROLES, testSummary, TIERS,
  type AssignmentsDraft, type AssignmentsView, type Model, type ModelDraft, type ModelTest, type Provider, type ProviderDraft,
} from "../../lib/models.js";

const providers = ref<Provider[]>([]);
const keysEnabled = ref(true);
const models = ref<Model[]>([]);
const view = ref<AssignmentsView | null>(null);
const assign = ref<AssignmentsDraft | null>(null);
const error = ref<string | null>(null);
const notice = ref<string | null>(null);
const busy = ref<string | null>(null);

async function load() {
  try {
    const [p, m, a] = await Promise.all([
      api<{ keysEnabled: boolean; providers: Provider[] }>("/api/llm/providers"),
      api<{ models: Model[] }>("/api/llm/models"),
      api<AssignmentsView>("/api/llm/assignments"),
    ]);
    providers.value = p.providers;
    keysEnabled.value = p.keysEnabled;
    models.value = m.models;
    view.value = a;
    assign.value = assignmentsDraft(a);
    error.value = null;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  }
}
onMounted(load);

const providerLabel = (id: string) => providers.value.find((p) => p.id === id)?.label ?? id;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
async function run(kind: string, f: () => Promise<void>) {
  busy.value = kind;
  try {
    await f();
  } catch (e) {
    notice.value = message(e);
  } finally {
    busy.value = null;
  }
}

// ---- providers ----------------------------------------------------------------------------------------
const providerColumns: Column[] = [
  { key: "label", label: "Provider" },
  { key: "baseUrl", label: "Base URL", hideBelow: "md" },
  { key: "key", label: "Key", width: "6rem" },
  { key: "concurrency", label: "At once", width: "6rem" },
];
const providerOpen = ref(false);
const providerSelected = ref<Provider | null>(null);
const pDraft = ref<ProviderDraft>(blankProvider());
const confirmProviderDelete = ref(false);

function openProvider(p: Provider) {
  if (p.builtin) return;
  providerSelected.value = p;
  pDraft.value = providerDraft(p);
  confirmProviderDelete.value = false;
  notice.value = null;
  providerOpen.value = true;
}
function addProvider() {
  providerSelected.value = null;
  pDraft.value = blankProvider();
  notice.value = null;
  providerOpen.value = true;
}
const saveProvider = () =>
  run("provider", async () => {
    const body = providerBody(pDraft.value);
    const p = providerSelected.value
      ? await api<Provider>(`/api/llm/providers/${encodeURIComponent(providerSelected.value.id)}`, { method: "PUT", json: body })
      : await api<Provider>("/api/llm/providers", { method: "POST", json: body });
    notice.value = `${p.label} saved`;
    providerOpen.value = false;
    await load();
  });
async function removeProvider() {
  if (!confirmProviderDelete.value) return void (confirmProviderDelete.value = true);
  const p = providerSelected.value!;
  await run("provider", async () => {
    await api(`/api/llm/providers/${encodeURIComponent(p.id)}`, { method: "DELETE" });
    notice.value = `${p.label} removed`;
    providerOpen.value = false;
    await load();
  });
}

// ---- models -------------------------------------------------------------------------------------------
const modelColumns: Column[] = [
  { key: "label", label: "Model" },
  { key: "provider", label: "Provider", hideBelow: "md" },
  { key: "name", label: "Provider's name", hideBelow: "lg" },
  { key: "everyone", label: "Everyone", width: "7rem" },
  { key: "test", label: "", width: "14rem" },
];
const tests = ref<Record<string, string>>({});
const modelOpen = ref(false);
const modelSelected = ref<Model | null>(null);
const mDraft = ref<ModelDraft>(blankModel());
const confirmModelDelete = ref(false);

function openModel(m: Model) {
  modelSelected.value = m;
  mDraft.value = modelDraft(m);
  confirmModelDelete.value = false;
  notice.value = null;
  modelOpen.value = true;
}
function addModel() {
  modelSelected.value = null;
  mDraft.value = blankModel(providers.value.find((p) => !p.builtin)?.id ?? "gemini");
  notice.value = null;
  modelOpen.value = true;
}
const saveModel = () =>
  run("model", async () => {
    const body = modelBody(mDraft.value);
    const m = modelSelected.value
      ? await api<Model>(`/api/llm/models/${encodeURIComponent(modelSelected.value.id)}`, { method: "PUT", json: body })
      : await api<Model>("/api/llm/models", { method: "POST", json: body });
    notice.value = `${m.label} saved`;
    modelOpen.value = false;
    await load();
  });
async function removeModel() {
  if (!confirmModelDelete.value) return void (confirmModelDelete.value = true);
  const m = modelSelected.value!;
  await run("model", async () => {
    await api(`/api/llm/models/${encodeURIComponent(m.id)}`, { method: "DELETE" });
    notice.value = `${m.label} removed`;
    modelOpen.value = false;
    await load();
  });
}
/**
 * The Everyone checkbox saves at once. A refused save puts the box back: its bound value never changed, so Vue would
 * leave the box showing what was not saved.
 */
const setEveryone = (m: Model, box: HTMLInputElement) =>
  run(`everyone:${m.id}`, async () => {
    try {
      await api(`/api/llm/models/${encodeURIComponent(m.id)}`, { method: "PUT", json: { ...modelBody(modelDraft(m)), everyone: box.checked } });
    } catch (e) {
      box.checked = m.everyone;
      throw e;
    }
    await load();
  });
const testModel = (m: Model) =>
  run(`test:${m.id}`, async () => {
    tests.value = { ...tests.value, [m.id]: "Testing…" };
    const r = await api<ModelTest>(`/api/llm/models/${encodeURIComponent(m.id)}/test`, { method: "POST" });
    tests.value = { ...tests.value, [m.id]: testSummary(r) };
  });

// ---- assignments --------------------------------------------------------------------------------------
const addOverride = () => assign.value!.modules.push({ module: view.value?.moduleIds[0] ?? "", tier: "standard", model: models.value[0]?.id ?? "" });
const removeOverride = (i: number) => assign.value!.modules.splice(i, 1);
const saveAssignments = () =>
  run("assignments", async () => {
    view.value = await api<AssignmentsView>("/api/llm/assignments", { method: "PUT", json: assignmentsBody(assign.value!) });
    assign.value = assignmentsDraft(view.value);
    notice.value = "Assignments saved; they apply to the next call";
  });
const modelOptions = computed(() => models.value.map((m) => ({ id: m.id, text: `${m.label} (${providerLabel(m.provider)})` })));
</script>

<template>
  <PageLayout eyebrow="System" title="Models" subtitle="The language models Friday's text work runs on: chat, agents and modules such as the brain. Voice stays on Gemini Live.">
    <p v-if="error" class="text-f-error">{{ error }}</p>
    <p v-if="notice && !providerOpen && !modelOpen" class="text-f-text-muted">{{ notice }}</p>

    <Card title="Providers">
      <template #header><Button @click="addProvider"><Icon name="plus" />New provider</Button></template>
      <p v-if="!keysEnabled" class="text-sm text-f-warning">API keys can't be stored without <code class="font-mono">FRIDAY_MASTER_KEY</code>; providers without a key still work.</p>
      <DataTable :columns="providerColumns" :rows="providers" row-key="id" clickable empty="No providers" @row-click="openProvider">
        <template #cell-label="{ row }">
          <span class="text-f-text-bright">{{ (row as Provider).label }}</span>
          <Badge v-if="(row as Provider).builtin" class="ml-2">built in</Badge>
        </template>
        <template #cell-baseUrl="{ row }">
          <span class="font-mono text-xs text-f-text-muted break-all">{{ (row as Provider).builtin ? "Gemini API (GEMINI_API_KEY)" : (row as Provider).baseUrl }}</span>
        </template>
        <template #cell-key="{ row }"><span class="text-f-text-muted">{{ (row as Provider).hasKey ? "set" : "none" }}</span></template>
        <template #cell-concurrency="{ row }"><span class="text-f-text-muted">{{ (row as Provider).concurrency }}</span></template>
      </DataTable>
    </Card>

    <Card title="Models">
      <template #header><Button @click="addModel"><Icon name="plus" />New model</Button></template>
      <DataTable :columns="modelColumns" :rows="models" row-key="id" clickable empty="No models yet: add one on a provider" @row-click="openModel">
        <template #cell-label="{ row }"><span class="text-f-text-bright">{{ (row as Model).label }}</span></template>
        <template #cell-provider="{ row }"><span class="text-f-text-muted">{{ providerLabel((row as Model).provider) }}</span></template>
        <template #cell-name="{ row }"><code class="font-mono text-xs">{{ (row as Model).name }}</code></template>
        <template #cell-everyone="{ row }">
          <label class="flex items-center gap-2 text-sm" @click.stop>
            <input type="checkbox" class="accent-f-accent" :checked="(row as Model).everyone" :disabled="busy !== null" :aria-label="`Everyone may use ${(row as Model).label}`" @change="setEveryone(row as Model, $event.target as HTMLInputElement)" />
          </label>
        </template>
        <template #cell-test="{ row }">
          <span class="flex items-center gap-2" @click.stop>
            <Button variant="ghost" :disabled="busy !== null" @click="testModel(row as Model)">Test</Button>
            <span class="text-xs text-f-text-muted" data-test-result>{{ tests[(row as Model).id] }}</span>
          </span>
        </template>
      </DataTable>
    </Card>

    <Card v-if="assign && view" title="Assignments">
      <p class="text-sm text-f-text-muted">Which model each role runs on. Default keeps the environment's model on Gemini. A changed assignment applies to the next call, chat turn or agent run.</p>
      <div class="flex flex-col gap-3">
        <label v-for="r in ROLES" :key="r" class="flex flex-col gap-1 text-sm md:flex-row md:items-center md:gap-4">
          <span class="md:w-56"><span class="text-f-text-bright">{{ ROLE_LABELS[r].label }}</span><br /><span class="text-xs text-f-text-muted">{{ ROLE_LABELS[r].hint }}</span></span>
          <select v-model="assign.roles[r]" :aria-label="ROLE_LABELS[r].label" class="surface-inset px-3 py-2 text-f-text outline-none focus:border-f-accent md:flex-1">
            <option value="">{{ defaultLabel(view.roles[r].default) }}</option>
            <option v-for="o in modelOptions" :key="o.id" :value="o.id">{{ o.text }}</option>
          </select>
        </label>
      </div>
      <div class="flex flex-col gap-2 text-sm">
        <div class="flex items-center justify-between">
          <span class="text-f-text-bright">Module overrides</span>
          <Button variant="ghost" :disabled="!models.length" @click="addOverride"><Icon name="plus" />Add</Button>
        </div>
        <p v-if="!assign.modules.length" class="text-xs text-f-text-muted">Give one module its own model, such as the brain's nightly passes on a local model.</p>
        <div v-for="(o, i) in assign.modules" :key="i" class="flex flex-wrap items-center gap-2" data-override>
          <select v-model="o.module" aria-label="Module" class="surface-inset px-3 py-2 text-f-text">
            <option v-for="id in view.moduleIds" :key="id" :value="id">{{ id }}</option>
          </select>
          <select v-model="o.tier" aria-label="Tier" class="surface-inset px-3 py-2 text-f-text">
            <option v-for="t in TIERS" :key="t" :value="t">{{ t }}</option>
          </select>
          <select v-model="o.model" aria-label="Model" class="surface-inset min-w-0 flex-1 px-3 py-2 text-f-text">
            <option v-for="m in modelOptions" :key="m.id" :value="m.id">{{ m.text }}</option>
          </select>
          <Button variant="ghost" :title="`Remove ${o.module} (${o.tier})`" @click="removeOverride(i)"><Icon name="close" /></Button>
        </div>
      </div>
      <div class="flex justify-end"><Button :disabled="busy !== null" @click="saveAssignments">{{ busy === "assignments" ? "Saving…" : "Save assignments" }}</Button></div>
    </Card>

    <Drawer v-model:open="providerOpen" :title="providerSelected ? pDraft.label : 'New provider'" subtitle="An OpenAI-compatible server: Ollama, vLLM, llama.cpp, OpenAI itself">
      <p v-if="notice && providerOpen" class="text-sm text-f-error">{{ notice }}</p>
      <Input v-if="!providerSelected" v-model="pDraft.id" label="Id" placeholder="gpu-box" />
      <Input v-model="pDraft.label" label="Label" placeholder="GPU box" />
      <Input v-model="pDraft.baseUrl" label="Base URL" placeholder="http://192.168.1.90:11434/v1" />
      <label class="flex flex-col gap-1 text-sm">
        <span class="text-f-text-muted">Calls at once</span>
        <input v-model.number="pDraft.concurrency" type="number" min="1" max="16" class="surface-inset w-24 px-3 py-2 text-f-text" />
      </label>
      <label class="flex flex-col gap-1 text-sm">
        <span class="text-f-text-muted">API key</span>
        <input
          v-model="pDraft.apiKey"
          type="password"
          autocomplete="off"
          :disabled="!keysEnabled"
          :placeholder="providerSelected?.hasKey && !pDraft.removeKey ? '•••••• stored, leave blank to keep' : 'none (local servers usually need none)'"
          class="surface-inset px-3 py-2 font-mono text-f-text placeholder:text-f-text-muted disabled:opacity-50"
        />
      </label>
      <label v-if="providerSelected?.hasKey" class="flex items-center gap-2 text-sm">
        <input v-model="pDraft.removeKey" type="checkbox" class="accent-f-accent" />
        <span>Remove key</span>
      </label>
      <template #footer>
        <Button v-if="providerSelected" variant="danger" :disabled="busy !== null" @click="removeProvider">{{ confirmProviderDelete ? "Confirm remove" : "Remove" }}</Button>
        <span class="flex-1"></span>
        <Button :disabled="busy !== null || !canSaveProvider(pDraft)" @click="saveProvider">{{ busy === "provider" ? "Saving…" : "Save" }}</Button>
      </template>
    </Drawer>

    <Drawer v-model:open="modelOpen" :title="modelSelected ? mDraft.label : 'New model'" subtitle="A model on one of the providers">
      <p v-if="notice && modelOpen" class="text-sm text-f-error">{{ notice }}</p>
      <Input v-if="!modelSelected" v-model="mDraft.id" label="Id" placeholder="qwen-14b" />
      <label class="flex flex-col gap-1 text-sm">
        <span class="text-f-text-muted">Provider</span>
        <select v-model="mDraft.provider" class="surface-inset px-3 py-2 text-f-text">
          <option v-for="p in providers" :key="p.id" :value="p.id">{{ p.label }}</option>
        </select>
      </label>
      <Input v-model="mDraft.name" label="Provider's model name" placeholder="qwen3:14b" />
      <Input v-model="mDraft.label" label="Label" placeholder="Qwen 14B" />
      <label class="flex items-center gap-2 text-sm">
        <input v-model="mDraft.everyone" type="checkbox" class="accent-f-accent" />
        <span>Everyone may pick it for their agents (otherwise admins only)</span>
      </label>
      <template #footer>
        <Button v-if="modelSelected" variant="danger" :disabled="busy !== null" @click="removeModel">{{ confirmModelDelete ? "Confirm remove" : "Remove" }}</Button>
        <span class="flex-1"></span>
        <Button :disabled="busy !== null || !canSaveModel(mDraft)" @click="saveModel">{{ busy === "model" ? "Saving…" : "Save" }}</Button>
      </template>
    </Drawer>
  </PageLayout>
</template>

<script lang="ts">
import { Icon } from "@friday/portal-ui";
export default { components: { Icon } };
</script>
