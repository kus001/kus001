Hi, I'm [Kush](https://github.com/kus001/Portfolio-Site). I like to build things!

<a href="https://kus001.github.io/focus-timer/"><img src="https://raw.githubusercontent.com/kus001/kus001/main/focus-heatmap.svg?v=9f2bdf5e" alt="Focus heatmap from my focus timer" width="100%"></a>

{{ $coding := wakatimeData -}}
{{ if or $coding.Projects $coding.Languages -}}
### Recent coding

<sub>Tracked with Hackatime</sub>

```text
{{ wakatimeDoubleCategoryBar "Languages:" $coding.Languages "Projects:" $coding.Projects 5 }}
```
{{- else -}}
<a href="https://hackatime.hackclub.com"><img src="https://github-readme-stats.hackclub.dev/api/wakatime?username=54188&amp;api_domain=hackatime.hackclub.com&amp;theme=react&amp;custom_title=Hackatime+Stats&amp;layout=compact&amp;cache_seconds=0&amp;langs_count=8" alt="Hackatime stats"></a>
{{- end }}
