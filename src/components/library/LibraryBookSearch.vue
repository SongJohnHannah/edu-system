<template>
  <div class="library-input-group">
    <label class="library-field" :for="inputId">书名或 ISBN</label>
    <form class="library-inline" @submit.prevent="search">
      <input :id="inputId" :value="modelValue" class="library-input" type="search" autocomplete="off" maxlength="255"
        placeholder="输入书名，或扫描 / 输入 ISBN" :disabled="disabled || scanning" @input="changeInput($event.target.value)" />
      <button type="submit" class="library-button" :disabled="locked || !modelValue.trim()">搜索</button>
    </form>
    <div class="library-inline">
      <LibraryCamera :label="scanning ? '正在识别…' : '扫描 ISBN'" :disabled="locked" primary barcode
        @isbn="submit($event, { openCover: true })" @photo="scanPhotos([$event], true)" />
      <button type="button" class="library-button" :disabled="locked" @click="gallery.click()">{{ paired ? '选择条码和封面照片' : '选择条码照片' }}</button>
      <input ref="gallery" type="file" accept="image/*" :multiple="paired" hidden @change="scan" />
    </div>
    <p v-if="message" class="library-error" role="alert">{{ message }}</p>
    <p v-if="searching" class="library-empty" role="status">正在搜索书库…</p>
    <template v-if="matches">
      <p v-if="!matches.length" class="library-empty" role="status">书库没有找到这本书。可修改书名，或扫描、输入 ISBN。</p>
      <ul v-else class="library-book-matches" aria-label="匹配的图书">
        <li v-for="book in matches" :key="book.id">
          <button type="button" class="library-book-match" :disabled="locked" @click="submit(book.isbn)">
            <strong>{{ book.title }}</strong><small>{{ book.isbn }}</small>
          </button>
        </li>
      </ul>
      <p v-if="hasMore" class="library-empty">还有更多结果，可输入更完整的书名。</p>
    </template>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, ref } from 'vue'
import { normalizeIsbn } from '../../../shared/isbn.js'
import { api } from '../../utils/api.js'
import { readPhoto } from './coverPhoto.js'
import { createIsbnReader } from './isbnReader.js'
import LibraryCamera from './LibraryCamera.vue'

const props = defineProps({ modelValue: { type: String, default: '' }, disabled: Boolean, paired: Boolean, inputId: { type: String, required: true } })
const emit = defineEmits(['update:modelValue', 'isbn'])
const gallery = ref(null)
const scanning = ref(false)
const searching = ref(false)
const message = ref('')
const matches = ref(null)
const hasMore = ref(false)
const locked = computed(() => props.disabled || scanning.value || searching.value)
let searchVersion = 0

function clearSearch() {
  searchVersion++
  searching.value = false
  message.value = ''
  matches.value = null
  hasMore.value = false
}

function changeInput(value) {
  clearSearch()
  emit('update:modelValue', value)
}

function submit(value, options) {
  if (props.disabled) return
  const isbn = normalizeIsbn(value)
  clearSearch()
  message.value = isbn ? '' : '请检查 ISBN 号码，或重新拍摄书背条码'
  if (isbn) {
    emit('update:modelValue', isbn)
    emit('isbn', isbn, options)
  }
}

async function search() {
  const query = props.modelValue.trim()
  if (locked.value || !query) return
  const digits = query.replace(/[\s-]/g, '')
  if (normalizeIsbn(query) || /^ISBN(?:-1[03])?\s*[:：]?\s*\d/i.test(query) || /^(?:\d{9}[\dXx]|\d{13})$/.test(digits)) {
    submit(query)
    return
  }
  clearSearch()
  const current = searchVersion
  searching.value = true
  try {
    const result = await api.get(`/library/books?${new URLSearchParams({ q: query })}`)
    if (current !== searchVersion) return
    if (!result.hasMore && result.items.length === 1) submit(result.items[0].isbn)
    else {
      matches.value = result.items
      hasMore.value = result.hasMore
    }
  } catch (err) { if (current === searchVersion) message.value = err.message }
  finally { if (current === searchVersion) searching.value = false }
}

function scan(event) {
  const files = Array.from(event.target.files)
  event.target.value = ''
  return scanPhotos(files)
}

async function scanPhotos(files, openCover = false) {
  if (!files.length || locked.value) return
  if (files.length > 2) {
    message.value = '请选择一张条码照片，或条码和封面各一张。'
    return
  }
  scanning.value = true
  clearSearch()
  try {
    const reader = await createIsbnReader()
    for (const [index, file] of files.entries()) {
      let isbn
      try { isbn = normalizeIsbn(await reader.fromImage(await readPhoto(file))) }
      catch { continue }
      if (!isbn) continue
      submit(isbn, { openCover, cover: files.length === 2 ? files[1 - index] : null })
      return
    }
    message.value = '未识别到 ISBN 条码，请选择清晰的条码照片或输入号码。'
  } catch { message.value = '未识别到 ISBN 条码，请靠近拍清楚，或输入条码下的号码' }
  finally { scanning.value = false }
}

onBeforeUnmount(() => { searchVersion++ })
</script>
