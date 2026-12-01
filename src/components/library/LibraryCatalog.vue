<template>
  <section v-show="editorIsbn === null" class="library-panel" aria-labelledby="library-catalog-heading">
    <div class="library-catalog-heading library-panel-heading">
      <h2 id="library-catalog-heading">书库</h2>
      <button ref="addBook" type="button" class="library-button primary" @click="editBook()">录入图书</button>
    </div>
    <form class="library-inline" @submit.prevent="search">
      <label class="library-sr-only" for="library-catalog-search">搜索书库</label>
      <input id="library-catalog-search" v-model="query" class="library-input" placeholder="按书名或 ISBN 搜索" maxlength="255" />
      <button type="submit" class="library-button">搜索</button>
    </form>
    <p v-if="loading" class="library-empty" role="status">正在读取书库…</p>
    <p v-else-if="error" class="library-error" role="alert">{{ error }}</p>
    <p v-else-if="!books.length" class="library-empty">没有匹配的图书。</p>
    <ul v-else class="library-catalog-grid">
      <li v-for="book in books" :key="book.id" class="library-catalog-book">
        <button type="button" class="library-book-card" :aria-label="`编辑《${book.title}》`" @click="editBook(book.isbn)">
          <span class="library-book-art"><img v-if="book.cover" :src="book.cover" alt="" loading="lazy" /><NavIcon v-else name="library" :size="40" /></span>
          <span class="library-book-info"><strong>{{ book.title }}</strong><small>{{ book.isbn }}</small><span class="library-book-edit-label">编辑</span></span>
        </button>
      </li>
    </ul>
    <div v-if="page > 1 || hasMore" class="library-pagination" aria-label="书库分页">
      <button type="button" class="library-button compact" :disabled="page === 1 || loading" @click="load(page - 1)">上一页</button>
      <span>第 {{ page }} 页</span>
      <button type="button" class="library-button compact" :disabled="!hasMore || loading" @click="load(page + 1)">下一页</button>
    </div>
  </section>
  <div v-if="editorIsbn !== null" ref="editor" class="library-catalog-editor" tabindex="-1" role="region" aria-label="图书资料编辑">
    <button type="button" class="library-button" @click="closeEditor">返回书库</button>
    <LibraryBookForm :key="editorIsbn" :initial-isbn="editorIsbn" @saved="load()" />
  </div>
</template>

<script setup>
import { nextTick, onMounted, ref } from 'vue'
import LibraryBookForm from './LibraryBookForm.vue'
import NavIcon from '../NavIcon.vue'
import { api } from '../../utils/api.js'

const query = ref('')
const books = ref([])
const loading = ref(false)
const error = ref('')
const page = ref(1)
const hasMore = ref(false)
const addBook = ref(null)
const editor = ref(null)
const editorIsbn = ref(null)
let previousFocus
let appliedQuery = ''
let request = 0

async function load(targetPage = 1) {
  const current = ++request
  loading.value = true
  error.value = ''
  try {
    const result = await api.get(`/library/books?${new URLSearchParams({ q: appliedQuery, page: targetPage })}`)
    if (current !== request) return
    books.value = result.items
    page.value = targetPage
    hasMore.value = result.hasMore
  } catch (err) { if (current === request) { error.value = err.message; hasMore.value = false } }
  finally { if (current === request) loading.value = false }
}

function search() {
  appliedQuery = query.value.trim()
  void load()
}

async function editBook(isbn = '') {
  previousFocus = document.activeElement
  editorIsbn.value = isbn
  await nextTick()
  editor.value?.focus()
  editor.value?.scrollIntoView({ block: 'start' })
}

async function closeEditor() {
  editorIsbn.value = null
  await nextTick()
  if (previousFocus?.isConnected) previousFocus.focus()
  else addBook.value?.focus()
}

onMounted(() => load())
</script>
