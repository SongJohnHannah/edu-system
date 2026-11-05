<template>
  <div class="hours-history fade-in">
    <div class="page-header">
      <div>
        <OfficeButton class="btn btn-secondary back-btn" @click="goBack">
          ← 返回学生列表
        </OfficeButton>
        <h1 class="page-title">{{ student?.name || '学生' }} - 课时记录</h1>
        <p class="page-subtitle">查看该学生的所有课时变更记录</p>
      </div>
    </div>

    <div v-if="loading" class="empty-state" role="status">正在加载课时历史…</div>
    <div v-else-if="loadError" class="empty-state" role="alert"><p>课时历史加载失败，请重试</p><OfficeButton class="btn btn-secondary" @click="loadHistory">重试</OfficeButton></div>
    <template v-else>
    <div class="stats-card" v-if="student">
      <div class="stat-item">
        <span class="stat-label">总课时</span>
        <span class="stat-value">{{ student.totalHours }}</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">已用课时</span>
        <span class="stat-value">{{ student.usedHours || 0 }}</span>
      </div>
      <div class="stat-item highlight">
        <span class="stat-label">剩余课时</span>
        <span class="stat-value">{{ (student.totalHours || 0) - (student.usedHours || 0) }}</span>
      </div>
      <div class="stat-divider"></div>
      <div class="stat-item">
        <span class="stat-label">累计添加</span>
        <span class="stat-value add">+{{ totalAdded }}</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">累计减少</span>
        <span class="stat-value subtract">-{{ totalSubtracted }}</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">累计扣除</span>
        <span class="stat-value deduct">-{{ totalDeducted }}</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">累计还原</span>
        <span class="stat-value restore">+{{ totalRestored }}</span>
      </div>
    </div>

    <div class="stats-card gift-stats" v-if="student">
      <div class="stat-item">
        <span class="stat-label">集训课时（赠）</span>
        <span class="stat-value gift">{{ student.giftTotalHours || 0 }}</span>
      </div>
      <div class="stat-item">
        <span class="stat-label">赠课已用</span>
        <span class="stat-value">{{ student.giftUsedHours || 0 }}</span>
      </div>
      <div class="stat-item highlight">
        <span class="stat-label">赠课剩余</span>
        <span class="stat-value" :class="{ 'gift-negative': giftRemaining < 0 }">{{ giftRemaining }}</span>
      </div>
      <div class="stat-divider"></div>
      <OfficeButton class="btn btn-secondary gift-adjust-btn" @click="openGiftModal">调整集训课时（赠）</OfficeButton>
    </div>

    <div class="filter-bar" v-if="records.length > 0">
      <SearchSelect
        v-model="filterType"
        :options="[
          { value: '', label: '全部类型' },
          { value: 'add', label: '添加' },
          { value: 'subtract', label: '减少' },
          { value: 'deduct', label: '扣除' },
          { value: 'restore', label: '还原' }
        ]"
        placeholder="全部类型"
        :searchable="false"
      />
      <SearchSelect
        v-model="filterHoursType"
        :options="[
          { value: '', label: '全部课时类型' },
          { value: 'normal', label: '正常课时' },
          { value: 'gift', label: '集训课时（赠）' }
        ]"
        placeholder="全部课时类型"
        :searchable="false"
      />
    </div>

    <div class="table-container">
      <template v-if="filteredRecords.length > 0">
      <OfficeTable class="table history-table">
        <thead>
          <tr>
            <th>日期</th>
            <th>类型</th>
            <th>课时类型</th>
            <th>课时</th>
            <th>备注</th><th>操作人</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="record in filteredRecords" :key="record.id">
            <td>{{ formatDate(record.createdAt) }}</td>
            <td>
              <span class="badge" :class="getTypeClass(record.type)">
                {{ getTypeText(record.type) }}
              </span>
            </td>
            <td><span class="pool-tag" :class="getHoursTypeClass(record.hoursType || 'normal')">{{ getHoursTypeText(record.hoursType) }}</span></td>
            <td :class="getHoursClass(record.type)">
              {{ (record.type === 'deduct' || record.type === 'subtract') ? '-' : '+' }}{{ record.hours ?? 0 }}
            </td>
            <td>{{ record.remark || '-' }}</td><td>{{ record.operator || '历史记录未提供' }}</td>
          </tr>
        </tbody>
      </OfficeTable>
      <div class="history-mobile-list">
        <article v-for="record in filteredRecords" :key="record.id" class="history-mobile-card">
          <dl>
            <div><dt>日期</dt><dd>{{ formatDate(record.createdAt) }}</dd></div>
            <div><dt>类型</dt><dd><span class="badge" :class="getTypeClass(record.type)">{{ getTypeText(record.type) }}</span></dd></div>
            <div><dt>课时类型</dt><dd><span class="pool-tag" :class="getHoursTypeClass(record.hoursType || 'normal')">{{ getHoursTypeText(record.hoursType) }}</span></dd></div>
            <div><dt>课时</dt><dd :class="getHoursClass(record.type)">{{ (record.type === 'deduct' || record.type === 'subtract') ? '-' : '+' }}{{ record.hours ?? 0 }}</dd></div>
            <div><dt>备注</dt><dd>{{ record.remark || '-' }}</dd></div>
            <div><dt>操作人</dt><dd>{{ record.operator || '历史记录未提供' }}</dd></div>
          </dl>
        </article>
      </div>
      </template>
      <div class="empty-state" v-else>
        <p>{{ filterType ? '该类型暂无课时记录' : '该学生暂无课时记录' }}</p>
      </div>
    </div>
    </template>

    <OfficeModal v-model:show="showGiftModal" @update:show="value => { if (!value) closeGiftModal() }">
      <div class="modal">
        <h2 class="modal-title">调整集训课时（赠）</h2>
        <div class="form-group">
          <label>操作类型</label>
          <div class="gift-type-options">
            <OfficeButton type="button" class="btn" :class="giftForm.type === 'add' ? 'btn-primary' : 'btn-secondary'" @click="giftForm.type = 'add'">增加赠课</OfficeButton>
            <OfficeButton type="button" class="btn" :class="giftForm.type === 'subtract' ? 'btn-primary' : 'btn-secondary'" @click="giftForm.type = 'subtract'">减少赠课</OfficeButton>
          </div>
        </div>
        <div class="form-group">
          <label>课时数</label>
          <OfficeInput type="number" class="input" v-model.number="giftForm.hours" min="0.5" step="0.5" placeholder="请输入课时数" />
        </div>
        <div class="form-group">
          <label>备注</label>
          <OfficeInput class="input" v-model="giftForm.remark" maxlength="200" placeholder="可选，如：集训赠送" />
        </div>
        <div class="modal-actions">
          <OfficeButton class="btn btn-secondary" @click="closeGiftModal">取消</OfficeButton>
          <OfficeButton class="btn btn-primary" :disabled="giftSubmitting" @click="saveGiftHours">{{ giftSubmitting ? '提交中...' : '确认' }}</OfficeButton>
        </div>
      </div>
    </OfficeModal>
  </div>
</template>

<script setup>
import { ref, computed, watch, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getStudents, getHourRecordsByStudent, addHours, subtractHours } from '../utils/storage'
import SearchSelect from '../components/SearchSelect.vue'
import { useToast } from '../composables/useToast.js'

const route = useRoute()
const router = useRouter()
const toast = useToast()
const student = ref(null)
const records = ref([])
const filterType = ref('')
const filterHoursType = ref('')
const showGiftModal = ref(false)
const giftSubmitting = ref(false)
const giftForm = ref({ type: 'add', hours: 1, remark: '' })
const loading = ref(true)
const loadError = ref(false)
let loadRequestId = 0
let loadErrorToast = null

async function loadHistory() {
  const requestId = ++loadRequestId
  const studentId = route.query.studentId
  if (!studentId) {
    loading.value = false
    router.push('/students')
    return
  }

  loading.value = true
  loadError.value = false
  student.value = null
  records.value = []
  try {
    const students = await getStudents() || []
    if (requestId !== loadRequestId) return
    const selectedStudent = students.find(s => s.id === studentId)
    if (!selectedStudent) {
      router.push('/students')
      return
    }
    const loadedRecords = await getHourRecordsByStudent(studentId) || []
    if (requestId !== loadRequestId) return
    student.value = selectedStudent
    records.value = loadedRecords
    toast.clearError(loadErrorToast)
    loadErrorToast = null
  } catch (error) {
    if (requestId !== loadRequestId) return
    records.value = []
    loadError.value = true
    loadErrorToast = toast.error(error.message || '课时历史加载失败')
  } finally { if (requestId === loadRequestId) loading.value = false }
}
watch(() => route.query.studentId, () => { filterType.value = ''; loadHistory() }, { immediate: true })
onUnmounted(() => { loadRequestId++ })

const giftRemaining = computed(() => Number(student.value?.giftTotalHours || 0) - Number(student.value?.giftUsedHours || 0))

const poolRecords = computed(() => {
  if (!filterHoursType.value) return records.value
  return records.value.filter(r => (r.hoursType || 'normal') === filterHoursType.value)
})

const filteredRecords = computed(() => {
  if (!filterType.value) return poolRecords.value
  return poolRecords.value.filter(r => r.type === filterType.value)
})

const totalAdded = computed(() => {
  return poolRecords.value
    .filter(r => r.type === 'add')
    .reduce((sum, r) => sum + (r.hours || 0), 0)
})

const totalSubtracted = computed(() => {
  return poolRecords.value
    .filter(r => r.type === 'subtract')
    .reduce((sum, r) => sum + (r.hours || 0), 0)
})

const totalDeducted = computed(() => {
  return poolRecords.value
    .filter(r => r.type === 'deduct')
    .reduce((sum, r) => sum + (r.hours || 0), 0)
})

const totalRestored = computed(() => {
  return poolRecords.value
    .filter(r => r.type === 'restore')
    .reduce((sum, r) => sum + (r.hours || 0), 0)
})

function formatDate(timestamp) {
  if (!timestamp) return '-'
  const date = new Date(typeof timestamp === 'string' ? timestamp.replace(' ', 'T') : timestamp)
  if (isNaN(date.getTime())) return '-'
  return date.toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function getTypeClass(type) {
  const classes = {
    add: 'badge-success',
    subtract: 'badge-warning',
    deduct: 'badge-danger',
    restore: 'badge-info'
  }
  return classes[type] || 'badge-secondary'
}

function getTypeText(type) {
  const texts = {
    add: '添加',
    subtract: '减少',
    deduct: '扣除',
    restore: '还原'
  }
  return texts[type] || type
}

function getHoursClass(type) {
  if (type === 'deduct' || type === 'subtract') return 'hours-deduct'
  return 'hours-add'
}

function getHoursTypeText(type) {
  return type === 'gift' ? '赠送' : '正常'
}

function getHoursTypeClass(type) {
  return type === 'gift' ? 'pool-gift' : 'pool-normal'
}

function openGiftModal() {
  if (!student.value) return
  giftForm.value = { type: 'add', hours: 1, remark: '' }
  showGiftModal.value = true
}

function closeGiftModal() {
  showGiftModal.value = false
}

async function saveGiftHours() {
  if (!student.value || giftSubmitting.value) return
  const hours = Number(giftForm.value.hours)
  if (!Number.isFinite(hours) || hours < 0.5 || hours > 10000 || !Number.isInteger(hours * 2)) {
    return toast.error('课时数须为 0.5 至 10000 之间的半课时倍数')
  }
  const type = giftForm.value.type
  giftSubmitting.value = true
  try {
    const updated = type === 'add'
      ? await addHours(student.value.id, hours, giftForm.value.remark, 'gift')
      : await subtractHours(student.value.id, hours, giftForm.value.remark, 'gift')
    if (updated?.id) student.value = updated
    closeGiftModal()
    await loadHistory()
    toast.success(type === 'add' ? `已增加 ${hours} 赠送课时` : `已减少 ${hours} 赠送课时`)
  } catch (error) {
    toast.error(error.message || '调整赠送课时失败')
  } finally {
    giftSubmitting.value = false
  }
}

function goBack() {
  router.push('/students')
}
</script>

<style scoped>
.hours-history {
  max-width: 800px;
  margin: 0 auto;
}

.page-header {
  margin-bottom: 24px;
}

.back-btn {
  margin-bottom: 16px;
}

.page-title {
  font-size: 32px;
  font-weight: 700;
  color: var(--color-text);
  margin-bottom: 4px;
}

.page-subtitle {
  color: var(--color-text-secondary);
  font-size: 15px;
}

.student-info {
  margin-bottom: 24px;
}

.info-card {
  display: flex;
  gap: 24px;
  background: white;
  border-radius: var(--radius-lg);
  padding: 20px 24px;
  box-shadow: var(--shadow-sm);
}

.info-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.info-label {
  font-size: 13px;
  color: var(--color-text-secondary);
}

.info-value {
  font-size: 24px;
  font-weight: 700;
  color: var(--color-text);
}

.info-item.highlight .info-value {
  color: var(--color-primary);
}

.stats-bar {
  display: flex;
  gap: 32px;
  background: white;
  border-radius: var(--radius-lg);
  padding: 20px 24px;
  margin-bottom: 16px;
  box-shadow: var(--shadow-sm);
}

.stats-card {
  display: flex;
  align-items: center;
  gap: 24px;
  background: white;
  border-radius: var(--radius-lg);
  padding: 20px 24px;
  margin-bottom: 24px;
  box-shadow: var(--shadow-sm);
}

.stat-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  min-width: 80px;
}

.stat-divider {
  width: 1px;
  height: 40px;
  background: var(--color-border);
}

.stat-label {
  font-size: 13px;
  color: var(--color-text-secondary);
}

.stat-value {
  font-size: 20px;
  font-weight: 700;
}

.stat-item.highlight .stat-value {
  color: var(--color-primary);
}

.stat-value.add { color: var(--color-success); }
.stat-value.subtract { color: var(--color-warning); }
.stat-value.deduct { color: var(--color-danger); }
.stat-value.restore { color: var(--color-primary); }

.filter-bar {
  margin-bottom: 16px;
}

.filter-bar .input {
  min-width: 160px;
}

.table-container {
  background: white;
  border-radius: var(--radius-lg);
  overflow: hidden;
  box-shadow: var(--shadow-sm);
}

.empty-state {
  text-align: center;
  padding: 64px 24px;
  color: var(--color-text-secondary);
}

.badge {
  display: inline-block;
  padding: 4px 12px;
  border-radius: 20px;
  font-size: 12px;
  font-weight: 500;
}

.badge-success { background: rgba(53, 124, 101, 0.1); color: var(--color-success); }
.badge-warning { background: rgba(173, 108, 29, 0.1); color: var(--color-warning); }
.badge-danger { background: rgba(179, 79, 80, 0.1); color: var(--color-danger); }
.badge-info { background: rgba(65, 120, 185, 0.1); color: var(--color-primary); }
.badge-secondary { background: rgba(99, 117, 138, 0.1); color: var(--color-text-secondary); }

.hours-add {
  color: var(--color-success);
  font-weight: 600;
}

.hours-deduct {
  color: var(--color-danger);
  font-weight: 600;
}

.history-mobile-list { display: none; }

@media (min-width: 600px) and (max-width: 900px) {
  .hours-history .history-table { display: table; width: 100%; table-layout: fixed; overflow: visible; }
  .history-table th, .history-table td { white-space: normal; overflow-wrap: anywhere; }
}

@media (max-width: 599px) {
  .table-container { background: transparent; overflow: visible; box-shadow: none; }
  .history-table { display: none; }
  .history-mobile-list { display: grid; gap: 10px; }
  .history-mobile-card { padding: 12px 14px; border: 1px solid var(--color-border); border-radius: var(--radius-lg); background: #fff; box-shadow: var(--shadow-sm); }
  .history-mobile-card dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 14px; margin: 0; }
  .history-mobile-card dl > div { min-width: 0; }
  .history-mobile-card dl > div:first-child { grid-column: 1 / -1; padding-bottom: 8px; border-bottom: 1px solid var(--color-border); }
  .history-mobile-card dt { margin-bottom: 4px; color: var(--color-text-secondary); font-size: 11px; }
  .history-mobile-card dd { margin: 0; overflow-wrap: anywhere; font-size: 13px; }
  .history-mobile-card .badge { padding: 3px 9px; }
}

@media (max-width: 768px) {
  .info-card {
    flex-wrap: wrap;
    gap: 16px;
  }

  .stats-bar {
    flex-wrap: wrap;
    gap: 16px;
  }

  .stats-card {
    flex-wrap: wrap;
    gap: 16px;
    padding: 16px;
  }

  .stat-item {
    min-width: 60px;
  }

  .stat-divider {
    display: none;
  }
}

.gift-stats {
  gap: 20px;
}

.stat-value.gift {
  color: #af52de;
}

.gift-negative {
  color: var(--color-danger) !important;
}

.gift-adjust-btn {
  margin-left: auto;
}

.pool-tag {
  display: inline-block;
  padding: 3px 9px;
  border-radius: 20px;
  font-size: 12px;
  font-weight: 500;
}

.pool-normal {
  background: rgba(65, 120, 185, 0.1);
  color: var(--color-primary);
}

.pool-gift {
  background: rgba(175, 82, 222, 0.12);
  color: #af52de;
}

.filter-bar {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

.modal {
  background: #fff;
  border-radius: var(--radius-lg);
  padding: 32px;
  width: 100%;
  max-width: 480px;
}

.modal-title {
  font-size: 22px;
  font-weight: 600;
  margin-bottom: 20px;
}

.form-group {
  margin-bottom: 16px;
}

.form-group label {
  display: block;
  font-size: 13px;
  color: var(--color-text-secondary);
  margin-bottom: 6px;
}

.gift-type-options {
  display: flex;
  gap: 10px;
}

.modal-actions {
  display: flex;
  gap: 12px;
  justify-content: flex-end;
  margin-top: 24px;
}
</style>
