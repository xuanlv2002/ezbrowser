// AI 工具 schema（side panel 发给模型 + content script 执行，同一份定义）。
// 所有绘制都以 CSS 选择器锚定 DOM 元素，坐标由页面实时测量，模型不猜像素。
(function () {
  var root = typeof window !== 'undefined' ? window : globalThis;
  var MP = (root.MP = root.MP || {});

  var COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'white', 'black'];
  var ANIMS = ['none', 'blink', 'pulse', 'dash'];

  function colorProp() {
    return { type: 'string', enum: COLORS, description: '颜色名，默认 red' };
  }
  function animProp() {
    return { type: 'string', enum: ANIMS, description: '动效：none 无 / blink 闪烁 / pulse 呼吸 / dash 流动虚线（仅箭头、方框）' };
  }

  MP.toolSchemas = [
    {
      type: 'function',
      function: {
        name: 'guide',
        description: '按你规划好的顺序在页面上逐步「引导」用户操作。每一步：整页压暗，只给目标元素留一个可点的洞（聚光），加文字标签，可带一个按钮。四种步骤：① input 步骤（input:true）：聚焦输入框等用户填完，点蒙版按钮确认（默认「填好了，继续」），结果带上用户填的值，再继续下一步——需要用户输入内容（填标题/表单/搜索词）时用它，别用无按钮步骤（会白动往下走）。② manual 步骤（manual:true）：用户自己操作（如点上传按钮选文件、文件选择器、拖拽、验证码）——不代点，聚光照亮目标，用户做完后点蒙版按钮确认（默认「我已完成，继续」）；目标是 file input 或包着 file input 的 label 时自动当 manual 处理。③ 带 button 的步骤：页面出现按钮，点击按钮 = 点击目标元素本身（共享点击）；系统等用户点了，立刻观察页面变化（DOM 变动 / URL 跳转）并把结果返回给你，再执行你规划好的下一步。④ 不带 button、也不是 input/manual 的步骤：画完立即返回、这一步留在屏幕上（下一步绘制会替换它，整层蒙版在本次 run 结束时清掉），你可以接着画下一步或继续思考。一次调用传入一整条步骤线，执行期间不用再请求模型（先规划再执行）。如果点击打开了新标签页（target=_blank / window.open）：原页面变后台，这一步以 hidden:true 结束、后续步骤不再执行；系统会自动接管新标签页并返回 openedTab:true + 新标签页的 url/title，再补一条新标签页的 <agent_status> 让你继续。',
        parameters: {
          type: 'object',
          properties: {
            steps: {
              type: 'array',
              description: '按执行顺序排列的步骤（1~6 步）。后面的步骤应当是在前面步骤成功之后的页面状态。',
              items: {
                type: 'object',
                properties: {
                  selector: { type: 'string', description: '目标元素的 CSS 选择器（可直接用 <agent_status> 元素清单里的选择器）' },
                  text: { type: 'string', description: '画在目标旁边的简短文字（≤16 字）' },
                  button: { type: 'string', description: '可选的按钮文案（如「点这里」「下一步」）。给了按钮：这一步阻塞等用户点击后再继续，点击按钮等于点击目标元素。不给按钮：画完立即返回、留屏幕上不阻塞（步骤线中间的无按钮步骤按文字长度停留一段阅读时间后自动进入下一步；最后一步无按钮则留在屏幕上）。input / manual 步骤里 button 是确认按钮的文案（默认「填好了，继续」/「我已完成，继续」，不点击目标元素）。每步最多一个按钮。' },
                  input: { type: 'boolean', description: '输入型步骤：目标元素是输入框/文本域/可编辑区。聚光照亮并自动聚焦它，等用户输入后点蒙版按钮确认（默认「填好了，继续」），阻塞直到确认；结果带上用户填的值 value / filled。需要用户输入内容的步骤必须用 input:true，不要用无按钮步骤（它会自动往下走，用户来不及填）。' },
                  manual: { type: 'boolean', description: '手动步骤：用户自己操作目标元素（上传文件/选文件/拖拽/验证码等），蒙版不代点。聚光照亮目标，用户在里面操作完后点蒙版按钮确认（默认「我已完成，继续」，可用 button 自定义），阻塞直到确认；结果 manual:true、changed（等待期间页面有无变化）。目标本身是 file input（或包着 file input 的 label）时自动按 manual 处理。上传/选文件的步骤请用 manual:true，目标选页面上看得见的「上传」按钮/上传区域（不要选隐藏的 input[type=file]）。' },
                  dwell: { type: 'number', description: '可选：无按钮步骤在步骤线中间的停留毫秒数（缺省按文字长度自动算，下限 1600ms）。想凝练看久一点就调大。' },
                },
                required: ['selector'],
              },
            },
          },
          required: ['steps'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'ui_click',
        description: 'AI 直接点击：只用于「纯界面」操作——展开/折叠、打开下拉菜单、切 tab/选项面板、点「更多 / 查看全部」等，不提交表单、不跳转页面、不涉及 POST 或写接口。内容折叠着或被弹出层挡着时，先 ui_click 把它展开，再用 list_elements / highlight / guide 去指它。会自动滚到元素、点击后等页面稳定，返回 changed（页面有无变化）并自动附截图。会被拒绝（返回 ok:false，请改用 guide 让用户点）：表单提交/重置按钮、会跳转的链接、文件选择框、文字像提交/保存/删除/支付/发送/登录/上传/确认之类的元素。拿不准会不会触发写操作 → 用 guide。',
        parameters: {
          type: 'object',
          properties: {
            selector: { type: 'string', description: '要点击的元素的 CSS 选择器（展开按钮 / 下拉开关 / tab 等）' },
          },
          required: ['selector'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'list_elements',
        description: '列出页面上可见的可交互元素（按钮、链接、输入框等），每个带唯一 CSS 选择器和它在视口中的真实像素矩形 @x,y 宽×高。注意：<agent_status> 里已经带了当前视口的可交互元素清单，一般不需要再调它。',
        parameters: {
          type: 'object',
          properties: {
            filter: { type: 'string', description: '只保留文本/选择器/标签包含该子串的元素（不区分大小写）' },
            max: { type: 'number', description: '最多返回条数，默认 60' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'read_text',
        description: '读页面或某个元素的文本内容（含视口矩形信息），用来理解页面在讲什么。',
        parameters: {
          type: 'object',
          properties: {
            selector: { type: 'string', description: 'CSS 选择器，省略=整页正文' },
            max: { type: 'number', description: '最多字符数，默认 4000' },
          },
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'highlight',
        description: '用圆角框圈出匹配 selector 的元素（自动滚动到可见处再框）。坐标由页面实时测量。',
        parameters: {
          type: 'object',
          properties: {
            selector: { type: 'string', description: 'CSS 选择器（可匹配多个元素，最多框 10 个）' },
            color: colorProp(),
            anim: animProp(),
            fill: { type: 'boolean', description: '是否半透明填充，默认 false' },
            pad: { type: 'number', description: '框相对元素外扩的像素，默认 6' },
          },
          required: ['selector'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'arrow',
        description: '画一个从 from 元素指向 to 元素的箭头，起点终点自动落在两个元素的边缘上。',
        parameters: {
          type: 'object',
          properties: {
            from: { type: 'string', description: '起点元素的 CSS 选择器' },
            to: { type: 'string', description: '指向的元素 CSS 选择器' },
            color: colorProp(),
            anim: animProp(),
          },
          required: ['from', 'to'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'label',
        description: '在某个元素旁边写一段简短标注文字（自动贴到元素某一边，避开视口边缘）。',
        parameters: {
          type: 'object',
          properties: {
            selector: { type: 'string', description: '文字要贴着的元素 CSS 选择器' },
            text: { type: 'string', description: '文字内容，简短（≤16 字），可含 \\n 换行' },
            side: { type: 'string', enum: ['top', 'bottom', 'left', 'right'], description: '贴在元素的哪一边，默认 top' },
            color: colorProp(),
            size: { type: 'number', description: '字号，默认 18' },
            anim: animProp(),
          },
          required: ['selector', 'text'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'zoom',
        description: '把某个元素的画面放大截出来贴在它旁边（放大镜效果），用于让用户看清细节。',
        parameters: {
          type: 'object',
          properties: {
            selector: { type: 'string', description: '要放大的元素 CSS 选择器' },
            scale: { type: 'number', description: '放大倍数，默认 1.5，范围 1-3' },
            side: { type: 'string', enum: ['right', 'left', 'top', 'bottom'], description: '贴在元素的哪一边，默认自动选有空间的一侧' },
          },
          required: ['selector'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'scroll_to',
        description: '把页面滚动到某个元素（默认居中）。滚动后会自动返回新截图。',
        parameters: {
          type: 'object',
          properties: {
            selector: { type: 'string', description: 'CSS 选择器' },
            block: { type: 'string', enum: ['center', 'start', 'end'], description: '滚动对齐位置，默认 center' },
          },
          required: ['selector'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'clear_marks',
        description: '清除蒙版上所有标注。',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'undo_mark',
        description: '撤销蒙版上最近一次绘制。',
        parameters: { type: 'object', properties: {} },
      },
    },
    {
      type: 'function',
      function: {
        name: 'take_screenshot',
        description: '对当前页面（含蒙版标注）拍一张截图给你看。',
        parameters: { type: 'object', properties: {} },
      },
    },
  ];
})();
