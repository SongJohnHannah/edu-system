<template>
  <section class="library-panel" aria-labelledby="library-records-heading">
    <div class="library-panel-heading">
      <h2 id="library-records-heading">{{ returning ? '办理还书' : '借阅记录' }}</h2>
      <p v-if="returning">搜索书名或扫描 ISBN，核对借阅记录后确认归还。</p>
    </div>

    <LibraryBookCard v-if="returning" heading-id="library-return-book" :status="book ? '已入库' : ''">
      <LibraryBookSearch input-id="return-isbn" :model-value="isbnInput" :disabled="loading || saving"
        @update:model-value="changeIsbn" @isbn="matchIsbn" />
      <div v-if="book" class="library-book-details">
        <div class="library-cover-preview"><img :src="book.cover" alt="图书封面" /></div>
        <p class="library-return-book-name">{{ book.title }}</p>
      </div>
    </LibraryBookCard>
    <template v-else>
      <div class="library-toggle" role="group" aria-label="借阅记录状态">
        <button v-for="item in statuses" :key="item.value" type="button" :aria-pressed="status === item.value" @click="setStatus(item.value)">{{ item.label }}</button>
      </div>
      <form class="library-inline" @submit.prevent="applySearch">
        <label class="library-sr-only" for="library-record-search">搜索借阅记录</label>
        <input id="library-record-search" v-model="query" class="library-input" placeholder="按学生、书名或 ISBN 搜索" maxlength="255" />
        <button type="submit" class="library-button">搜索</button>
      </form>
    </template>

    <p v-if="loading" class="library-empty" role="status">正在读取记录…</p>
    <p v-else-if="searched && !error && !records.length" class="library-empty" role="status">{{ returning ? '这个 ISBN 没有待归还记录。' : '没有匹配的借阅记录。' }}</p>
    <p v-if="error" class="library-error" role="alert">{{ error }}</p>
    <p v-if="receipt" class="library-success" role="status">{{ receipt }}</p>

    <div v-if="records.length && !loading" class="library-table-wrap" tabindex="0" role="region" aria-label="借阅记录表">
      <table class="library-table">
        <thead><tr>
          <th v-if="returning" scope="col">选择</th>
          <th scope="col">图书</th><th scope="col">学生</th><th scope="col">借出</th>
          <th scope="col">{{ status === 'returned' ? '归还' : '已借出' }}</th>
        </tr></thead>
        <tbody>
          <tr v-for="loan in records" :key="loan.id" :class="{ 'library-row-selected': selectedId === loan.id }">
            <td v-if="returning"><input v-model="selectedId" type="radio" name="return-loan" :value="loan.id" :disabled="saving" :aria-label="`${loan.studentName} · ${dateTime(loan.borrowedAt)}`" /></td>
            <td><strong>{{ loan.title }}</strong><small>{{ loan.isbn }}</small></td>
            <td>{{ loan.studentName }}</td>
            <td>{{ dateTime(loan.borrowedAt) }}<small>{{ loan.borrowedBy }}</small></td>
            <td v-if="status === 'returned'">{{ dateTime(loan.returnedAt) }}<small>{{ loan.returnedBy }}</small></td>
            <td v-else><span class="library-days">{{ loan.daysOut }} 天</span></td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="page > 1 || hasMore" class="library-pagination" aria-label="记录分页">
      <button type="button" class="library-button compact" :disabled="page === 1 || loading || saving" @click="load(page - 1)">上一页</button>
      <span>第 {{ page }} 页</span>
      <button type="button" class="library-button compact" :disabled="!hasMore || loading || saving" @click="load(page + 1)">下一页</button>
    </div>

    <div v-if="returning && records.length && !loading" class="library-panel-actions">
      <span v-if="selected">{{ selected.studentName }} · {{ selected.title }} · 1 本</span>
      <button type="button" class="library-button primary" :disabled="!selected || saving" @click="confirmReturn">{{ saving ? '正在归还…' : '确认归还' }}</button>
    </div>
  </section>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import { api } from '../../utils/api.js'
import LibraryBookSearch from './LibraryBookSearch.vue'
import LibraryBookCard from './LibraryBookCard.vue'

const props = defineProps({ returning: Boolean })
const statuses = [{ value: 'outstanding', label: '待归还' }, { value: 'returned', label: '历史记录' }]
const status = ref('outstanding')
const isbnInput = ref('')
const isbn = ref('')
const book = ref(null)
const query = ref('')
const appliedQuery = ref('')
const records = ref([])
const selectedId = ref('')
const selected = computed(() => records.value.find(loan => loan.id === selectedId.value))
const loading = ref(false)
const saving = ref(false)
const searched = ref(false)
const page = ref(1)
const hasMore = ref(false)
const error = ref('')
const receipt = ref('')
let request = 0

const formatter = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
function dateTime(value) { return value ? formatter.format(new Date(value)) : '—' }

async function load(targetPage = 1, lookupBook = false) {
  const current = ++request
  loading.value = true
  error.value = ''
  selectedId.value = ''
  const params = new URLSearchParams({ status: status.value, page: targetPage })
  if (isbn.value) params.set('isbn', isbn.value)
  if (appliedQuery.value) params.set('q', appliedQuery.value)
  try {
    const [data, details] = await Promise.all([
      api.get(`/library/loans?${params}`),
      lookupBook ? api.get(`/library/books/lookup?${new URLSearchParams({ isbn: isbn.value })}`) : null
    ])
    if (current !== request) return
    if (details) book.value = details.book
    records.value = data.items
    hasMore.value = data.hasMore
    page.value = targetPage
    if (props.returning && targetPage === 1 && data.items.length === 1 && !data.hasMore) selectedId.value = data.items[0].id
  } catch (err) {
    if (current === request) { error.value = err.message; records.value = []; hasMore.value = false }
  } finally {
    if (current === request) { searched.value = true; loading.value = false }
  }
}

function changeIsbn(value) {
  if (value !== isbnInput.value) {
    book.value = null
    records.value = []
    selectedId.value = ''
    page.value = 1
    hasMore.value = false
    searched.value = false
    error.value = ''
  }
  isbnInput.value = value
}

function matchIsbn(code) {
  receipt.value = ''
  isbn.value = code
  void load(1, true)
}

function setStatus(value) {
  if (status.value === value) return
  status.value = value
  void load()
}

function applySearch() {
  appliedQuery.value = query.value.trim()
  void load()
}

async function confirmReturn() {
  if (!selected.value || saving.value) return
  saving.value = true
  error.value = ''
  try {
    const loan = await api.put(`/library/loans/${encodeURIComponent(selectedId.value)}/return`, {})
    receipt.value = `已归还 ${loan.studentName} 的《${loan.title}》一本`
    changeIsbn('')
    isbn.value = ''
  } catch (err) { error.value = err.message }
  finally { saving.value = false }
}

onMounted(() => { if (!props.returning) void load() })
</script>
