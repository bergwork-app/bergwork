import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeText, convertTextCase } from '../../../tools/js/text-tools-core.js';

test('counts user-perceived characters and multilingual words', () => {
  const stats = analyzeText('Hi 👩‍💻 é שלום 中文。', 'en');
  assert.equal(stats.characters, 15);
  assert.equal(stats.charactersNoSpaces, 11);
  assert.equal(stats.words, 4);
  assert.equal(stats.sentences, 1);
});

test('recognizes sentence boundaries without splitting common abbreviations', () => {
  assert.equal(analyzeText('Dr. Smith went home. 第二句。', 'en').sentences, 2);
});

test('converts Unicode identifiers without retaining punctuation', () => {
  const source = 'déjàVu ÜBER-café HTTPServer Hello, world! Straße';
  assert.equal(convertTextCase(source, 'camel', 'de'), 'déjàVuÜberCaféHttpServerHelloWorldStraße');
  assert.equal(convertTextCase(source, 'snake', 'de'), 'déjà_vu_über_café_http_server_hello_world_straße');
  assert.equal(convertTextCase('hALLO. wELT!', 'sentence', 'de'), 'Hallo. Welt!');
});

test('case conversion table: identifiers split at _, -, spaces, camel humps and acronyms; prose keeps punctuation (w13 case)', () => {
  const table = [
    // [input, mode, expected]
    ['user_name_field', 'camel', 'userNameField'],
    ['user_name_field', 'pascal', 'UserNameField'],
    ['user_name_field', 'kebab', 'user-name-field'],
    ['get-user-name', 'camel', 'getUserName'],
    ['getUserName', 'snake', 'get_user_name'],
    ['GetUserName', 'kebab', 'get-user-name'],
    ['HTTPServer', 'snake', 'http_server'],
    ['parseXMLDocument', 'camel', 'parseXmlDocument'],
    ['utf8String', 'snake', 'utf8_string'],
    ['version 2 final', 'camel', 'version2Final'],
    ['  Hello,   world!  ', 'snake', 'hello_world'],
    ["don't stop", 'camel', 'dontStop'],
    ['file.name/path', 'kebab', 'file-name-path'],
    ['first_name\nlastName\nZIP code', 'camel', 'firstName\nlastName\nzipCode'],
    ['the quick brown fox. it jumps! really? yes', 'title', 'The Quick Brown Fox. It Jumps! Really? Yes'],
    ['iPhone und McDonald', 'title', 'iPhone Und McDonald'],
    ['the lord of the rings: the return of the king', 'title', 'The Lord of the Rings: The Return of the King'],
    ['what is it for', 'title', 'What Is It For'],
    ['get-user-name', 'title', 'Get-User-Name'],
    ["don't panic, it's NASA's eBay", 'title', "Don't Panic, It's NASA's eBay"],
    ['THE QUICK BROWN FOX', 'title', 'The Quick Brown Fox'],
    ['chapter one\nthe end', 'title', 'Chapter One\nThe End'],
    ['hALLO. wELT!', 'sentence', 'Hallo. Welt!'],
    ['I think NASA sells iPhones. DO YOU?', 'sentence', 'I think NASA sells iPhones. DO YOU?'],
    ['THE END. REALLY.', 'sentence', 'The end. Really.'],
    ['iPhone und McDonald', 'upper', 'IPHONE UND MCDONALD'],
  ];
  const wrong = table
    .map(([input, mode, expected]) => [input, mode, expected, convertTextCase(input, mode, 'en')])
    .filter(([, , expected, actual]) => actual !== expected);
  assert.deepEqual(wrong, []);
});

test('hyphenated compounds count as one word (w13 word count)', () => {
  assert.equal(analyzeText('stop-me now', 'en').words, 2);
  assert.equal(analyzeText('a well-known state-of-the-art e-mail', 'en').words, 4);
  assert.equal(analyzeText('a - b', 'en').words, 2);
  assert.equal(analyzeText("don't go", 'en').words, 2);
});
