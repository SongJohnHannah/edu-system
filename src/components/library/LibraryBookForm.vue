<template>
  <section class="library-panel" :aria-labelledby="headingId">
    <div class="library-panel-heading">
      <h2 :id="headingId">{{ borrow ? '办理借书' : '录入图书' }}</h2>
      <p>{{ borrow ? '选择学生，再识别书背条码。每确认一次记一本。' : '已有 ISBN 会显示书库资料，新书可拍封面识别书名。' }}</p>
    </div>

    <div v-if="borrow" class="library-input-group">
      <label class="library-field" for="library-student">借阅学生</label>
      <SearchSelect id="library-student" v-model="studentId" :options="students" :disabled="studentLoading || busy" :input-props="{ 'aria-label': '借阅学生' }" placeholder="搜索全校学生姓名" />
      <p v-if="studentError" class="library-error" role="alert">{{ studentError }} <button type="button" class="library-text-button" @click="loadStudents">重试</button></p>
      <p v-else-if="!studentLoading && !students.length" class="library-empty">当前没有可选学生。</p>
    </div>

    <LibraryIsbnInput :input-id="borrow ? 'loan-isbn' : 'catalog-isbn'" :model-value="isbnInput" :disabled="busy || (borrow && !studentId)"
      @update:model-value="changeIsbn" @isbn="lookup" />

    <p v-if="busy && stage === 'lookup'" class="library-empty" role="status">正在查询书库…</p>
    <p v-if="error" class="library-error" role="alert">{{ error }}</p>
    <p v-if="receipt" class="library-success" role="status">{{ receipt }}</p>

    <div v-if="ready" class="library-book-editor">
      <div class="library-cover-preview">
        <img v-if="cover" :src="cover" alt="图书封面" />
        <div v-else class="library-cover-placeholder"><NavIcon name="library" :size="30" />封面照片</div>
      </div>
      <div class="library-input-group">
        <div class="library-book-context"><strong>{{ book ? '书库已有' : '首次录入' }}</strong><span>{{ isbn }}</span></div>
        <label class="library-field" :for="`${headingId}-title`">书名</label>
        <input :id="`${headingId}-title`" v-model="title" class="library-input" maxlength="255" :disabled="stage === 'save'" placeholder="识别结果可修改，也可以手动填写" />
        <div class="library-inline">
          <LibraryCamera label="拍封面" :disabled="busy" @photo="recognizeCoverPhoto" />
          <button type="button" class="library-button" :disabled="busy" @click="gallery.click()">选择封面照片</button>
          <input ref="gallery" type="file" accept="image/*" hidden @change="setCover" />
        </div>
        <p v-if="stage === 'cover'" class="library-empty" role="status">正在识别封面书名…</p>
        <div v-if="candidates.length > 1" class="library-candidates">
          <span>识别结果</span>
          <button v-for="candidate in candidates" :key="candidate" type="button" class="library-button compact" :disabled="busy" @click="title = candidate">{{ candidate }}</button>
        </div>
        <p v-if="coverMessage" class="library-empty" role="status">{{ coverMessage }}</p>
      </div>
    </div>

    <div v-if="ready" class="library-panel-actions">
      <button type="button" class="library-button primary" :disabled="!canSave" @click="confirmBook">
        {{ stage === 'save' ? '正在保存…' : borrow ? '确认借出' : '保存图书' }}
      </button>
    </div>
  </section>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue'
import SearchSelect from '../SearchSelect.vue'
import NavIcon from '../NavIcon.vue'
import LibraryIsbnInput from './LibraryIsbnInput.vue'
import LibraryCamera from './LibraryCamera.vue'
import { api } from '../../utils/api.js'
import { prepareCoverPhoto } from './coverPhoto.js'

const props = defineProps({ borrow: Boolean, initialIsbn: { type: String, default: '' } })
const emit = defineEmits(['saved'])
const headingId = props.borrow ? 'library-borrow-heading' : 'library-catalog-editor-heading'
const studentId = ref('')
const students = ref([])
const studentLoading = ref(false)
const studentError = ref('')
const isbnInput = ref(props.initialIsbn)
const isbn = ref('')
const book = ref(null)
const title = ref('')
const cover = ref('')
const candidates = ref([])
const stage = ref('')
const error = ref('')
const receipt = ref('')
const coverMessage = ref('')
const gallery = ref(null)
let pending = null

const busy = computed(() => !!stage.value)
const ready = computed(() => !!isbn.value)
const canSave = computed(() => ready.value && !!title.value.trim() && !!cover.value && !busy.value && (!props.borrow || !!studentId.value))

async function loadStudents() {
  studentLoading.value = true
  studentError.value = ''
  try { students.value = (await api.get('/library/students')).map(student => ({ value: student.id, label: student.name })) }
  catch (err) { studentError.value = err.message }
  finally { studentLoading.value = false }
}

function clearBook() {
  isbn.value = ''
  book.value = null
  title.value = ''
  cover.value = ''
  coverMessage.value = ''
  candidates.value = []
  error.value = ''
  pending = null
}

function changeIsbn(value) {
  if (value !== isbnInput.value) clearBook()
  isbnInput.value = value
}

function showBook(value) {
  book.value = value
  title.value = value?.title || ''
  cover.value = value?.cover || ''
}

async function lookup(code) {
  if (busy.value) return
  clearBook()
  receipt.value = ''
  stage.value = 'lookup'
  try {
    const { book: result } = await api.get(`/library/books/lookup?${new URLSearchParams({ isbn: code })}`)
    showBook(result)
    isbn.value = code
  } catch (err) { error.value = err.message }
  finally { stage.value = '' }
}

function setCover(event) {
  const file = event.target.files[0]
  event.target.value = ''
  return recognizeCoverPhoto(file)
}

async function recognizeCoverPhoto(file) {
  if (!file || busy.value) return
  stage.value = 'cover'
  coverMessage.value = ''
  candidates.value = []
  error.value = ''
  const oldTitle = title.value
  try {
    const photo = await prepareCoverPhoto(file)
    cover.value = photo.cover
    const result = await api.post('/library/covers/recognize', { cover: photo.ocr })
    candidates.value = result.titles
    if (title.value === oldTitle && !oldTitle.trim()) title.value = candidates.value[0] || ''
    if (!candidates.value.length) coverMessage.value = '没有识别到书名，可直接填写。'
    else if (oldTitle.trim() && candidates.value.length === 1 && candidates.value[0] !== title.value) coverMessage.value = `识别到「${candidates.value[0]}」，可手动更正书名。`
  } catch (err) { coverMessage.value = err.message }
  finally { stage.value = '' }
}

function newRequestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

async function confirmBook() {
  if (!canSave.value) return
  stage.value = 'save'
  error.value = ''
  receipt.value = ''
  const edit = { title: title.value, cover: cover.value }
  const current = book.value
  const details = current ? { id: current.id } : { isbn: isbn.value, ...edit }
  if (current && (current.title !== edit.title.trim() || current.cover !== edit.cover)) Object.assign(details, edit)
  try {
    if (props.borrow) {
      const payload = { studentId: studentId.value, book: details }
      const signature = JSON.stringify(payload)
      if (pending?.signature !== signature) pending = { signature, requestId: newRequestId() }
      const loan = await api.post('/library/loans', { ...payload, requestId: pending.requestId })
      receipt.value = `已为${loan.studentName}借出《${loan.title}》一本`
      changeIsbn('')
    } else {
      const saved = await api.post('/library/books', details)
      showBook(saved)
      receipt.value = `已保存《${saved.title}》`
      emit('saved')
    }
  } catch (err) { error.value = err.message }
  finally { stage.value = '' }
}

onMounted(() => {
  if (props.borrow) void loadStudents()
  else if (props.initialIsbn) void lookup(props.initialIsbn)
})
</script>
