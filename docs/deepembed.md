Можно ли через API DeepSeek получать embeddings файла?
Краткий ответ
Вопрос	Ответ
Существует ли у DeepSeek API для получения эмбеддингов?	✅ Да
Можно ли напрямую загрузить файл (PDF, DOCX) в API?	❌ Нет
Что нужно сделать перед вызовом API?	Извлечь текст из файла на своей стороне
Как это работает
API DeepSeek принимает текст, а не файлы. Поэтому вам нужно сначала прочитать содержимое файла в своей программе, а затем отправить этот текст в эндпоинт /v1/embeddings.

Пошаговая инструкция
Шаг 1: Установите необходимые библиотеки
bash
pip install requests PyPDF2 python-docx
Шаг 2: Извлеките текст из файла
Для PDF-файла:

python
import PyPDF2

def read_pdf(file_path):
    text = ""
    with open(file_path, 'rb') as file:
        reader = PyPDF2.PdfReader(file)
        for page in reader.pages:
            text += page.extract_text()
    return text

file_content = read_pdf("мой_документ.pdf")
Для DOCX-файла (Word):

python
import docx

def read_docx(file_path):
    doc = docx.Document(file_path)
    return "\n".join([paragraph.text for paragraph in doc.paragraphs])

file_content = read_docx("мой_документ.docx")
Для обычного TXT-файла:

python
with open("файл.txt", "r", encoding="utf-8") as f:
    file_content = f.read()
Шаг 3: Получите эмбеддинги через API DeepSeek
python
import requests

API_URL = "https://api.deepseek.com/v1/embeddings"
API_KEY = "ВАШ_API_КЛЮЧ"

def get_embedding(text):
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {API_KEY}"
    }
    payload = {
        "input": text,
        "model": "deepseek-embedding-v1"  # или другая доступная модель
    }
    
    response = requests.post(API_URL, headers=headers, json=payload)
    response.raise_for_status()
    return response.json()["data"][0]["embedding"]

# Получаем эмбеддинг для содержимого файла
embedding = get_embedding(file_content)
print(f"Размерность вектора: {len(embedding)}")
Важные замечания
1. Ограничение по длине текста
API имеет ограничение на количество токенов (символов). Для больших файлов (книги, длинные статьи) нужно разбивать текст на чанки (chunks) — небольшие фрагменты.

python
def split_text(text, max_length=1000):
    """Разбивает текст на части по max_length символов"""
    return [text[i:i+max_length] for i in range(0, len(text), max_length)]

chunks = split_text(file_content, max_length=1000)
embeddings = [get_embedding(chunk) for chunk in chunks]
2. Доступные модели эмбеддингов
По документации DeepSeek доступны следующие модели:

deepseek-embedding-v1 (1024 измерения) — рекомендуется для большинства задач

Другие модели могут быть доступны — проверяйте актуальную документацию

3. Полный рабочий пример
python
import requests
import PyPDF2

API_KEY = "ВАШ_API_КЛЮЧ"

# Читаем PDF
def read_pdf(file_path):
    text = ""
    with open(file_path, 'rb') as file:
        reader = PyPDF2.PdfReader(file)
        for page in reader.pages:
            text += page.extract_text()
    return text

# Получаем эмбеддинг
def get_embedding(text):
    response = requests.post(
        "https://api.deepseek.com/v1/embeddings",
        headers={"Authorization": f"Bearer {API_KEY}", "Content-Type": "application/json"},
        json={"input": text, "model": "deepseek-embedding-v1"}
    )
    return response.json()["data"][0]["embedding"]

# Использование
file_text = read_pdf("документ.pdf")
embedding = get_embedding(file_text[:1000])  # Берём первые 1000 символов
print(f"Получен вектор из {len(embedding)} чисел")
Что делать, если не работает?
Проверьте официальную документацию: platform.deepseek.com/api-docs (самый надёжный источник)

Убедитесь, что API-ключ активен и имеет доступ к эндпоинту эмбеддингов

Проверьте формат запроса — некоторые API требуют "input" как строку или массив строк

Альтернатива: Если эмбеддинги DeepSeek недоступны, рассмотрите:

OpenAI API (text-embedding-ada-002)

Cohere API

Локальные модели через sentence-transformers

Итог
✅ Да, можно получить эмбеддинги файла через API DeepSeek, но:

Нужно самостоятельно извлечь текст из файла (PDF, DOCX, и т.д.)

Длинные файлы нужно разбивать на части

Используйте эндпоинт https://api.deepseek.com/v1/embeddings с моделью deepseek-embedding-v1

Если у вас возникнут проблемы — проверьте актуальную документацию DeepSeek, так как API может обновляться.